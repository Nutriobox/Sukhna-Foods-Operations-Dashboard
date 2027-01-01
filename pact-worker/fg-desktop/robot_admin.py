"""Dashboard control of the FG desktop robot (owner 2026-12-10: "add these to the Sukhna dashboard,
so I don't need Claude's CloudShell or RDP for normal work": online status with last-seen time and
version, Restart, Update from GitHub, auto-fix for common problems).

Everything goes through the private Storage bucket "fg-robot" (the robot already uses it for run
reports), folder _robot/:
    _robot/<module>/status.json   written by the watcher every ~20 s (also while a challan runs)
    _robot/<module>/command.json  written by the dashboard (/api/fg-robot?module=..): {id, cmd, at}
    <module> = fg | sp | mr from module.txt next to the robot (default fg); one box per module.
                         cmd = restart | update | rollback
The watcher runs a command only between challans, and each command id only once (last-command.txt).

Update = download the robot's own files from GitHub (public repo, no token) at the latest commit of
UPDATE_BRANCH (update-branch.txt next to the robot, else the default below) -> check them (compile,
JSON, the robot's unit tests) -> back up the current files -> install -> "fg_watch.py --check" ->
restart. Any failed step keeps (or puts back) the old files. Never touched: .env.local, the arm file,
jobs_sync.py, wip_agent.py, logs, screenshots.

Auto-fix: a challan that failed on a screen-reading step BEFORE any lot was made in PACT (the note says
nothing was saved) is put back to pending by the watcher, at most AUTO_MAX times per challan.
Anything that may have saved something (lot made, Post pressed, "POSTED?") is never retried by itself.
"""
import datetime
import hashlib
import json
import os
import py_compile
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
BUCKET = "fg-robot"
MODULES = ("fg", "sp", "mr", "wip")   # owner 2026-12-10: one Windows user + robot per module: FG, Secondary Packing, Material Return; WIP added 2026-12-11 (WIP-ROBOT-PLAN.md)


def module_name(text):
    """Pure, tested. Content of module.txt -> module id (default fg)."""
    m = str(text or "").strip().lower()
    return m if m in MODULES else "fg"


def _read_module():
    try:
        return module_name(open(os.path.join(HERE, "module.txt"), encoding="utf-8").read())
    except OSError:
        return "fg"


MODULE = _read_module()
STATUS_PATH = "_robot/%s/status.json" % MODULE
COMMAND_PATH = "_robot/%s/command.json" % MODULE

# ---- Screen-to-server segregation (owner 2026-12-23: "MIS Screen -> sukhna-dev-1-ls, Cold Section ->
# sukhna-dev-2-ls ... routing must be based on the originating screen's unique device ID") ----
# _robot/servers.json in the private bucket (written by a person / Claude, never by a robot):
#   {"hosts":   {"EC2AMAZ-VCVQVG2": "sukhna-dev-1-ls", "EC2AMAZ-RP2TKB1": "sukhna-dev-2-ls"},   Windows name -> server
#    "home":    {"fg": "sukhna-dev-1-ls", "sp": "sukhna-dev-2-ls"},     where each module's robot ran before
#    "enforce": false | true | {"fg": true, "sp": false}}               the switch, per module if wanted
# The queue rows carry `server` (sql/screen_servers.sql; the site fills it from the submitting screen).
#   * No file, or this box not listed            -> everything exactly as before (LEGACY).
#   * Listed, switch off: the module's HOME robot works exactly as before; a robot of that module on the OTHER box
#     takes nothing at all (it would otherwise post the home box's challans).
#   * Listed, switch on: a robot asks the database only for its own server's rows. Rows with no server (a screen
#     that is not mapped, a plain browser) stay with the module's home robot, as before.
# A robot on a box that is not its module's home reports under _robot/<module>@<server>/ so the four robots
# never write each other's status or read each other's commands.
SERVERS_CONF = "_robot/servers.json"
LEGACY = {"server": None, "home": True, "enforce": False, "homes": {}}


def scope_of(conf, host, module):
    """Pure, tested. servers.json + this box's Windows name + module -> {"server", "home", "enforce", "homes"}."""
    if not isinstance(conf, dict):
        return dict(LEGACY)
    raw = conf.get("hosts") if isinstance(conf.get("hosts"), dict) else {}   # anything else = no box listed
    hosts = {str(k).strip().upper(): str(v).strip() for k, v in raw.items()}
    server = hosts.get(str(host or "").strip().upper()) or None
    if not server:
        return dict(LEGACY)
    homes = {str(k): str(v) for k, v in (conf.get("home") or {}).items()} if isinstance(conf.get("home"), dict) else {}
    enf = conf.get("enforce")
    on = enf.get(module) is True if isinstance(enf, dict) else enf is True
    return {"server": server, "home": homes.get(module) in (None, server), "enforce": on, "homes": homes}


def robot_dir(scope, module):
    """Pure, tested. The robot's folder under _robot/: the home robot keeps <module>, another box's gets <module>@<server>."""
    scope = scope or LEGACY
    return module if scope.get("home", True) or not scope.get("server") else "%s@%s" % (module, scope["server"])


def queue_filter(scope, module=None):
    """Pure, tested. What this robot may read of a module's queue (its own module by default):
    "" = every row (as before), None = no row at all, else a PostgREST filter on the `server` column."""
    scope = scope or LEGACY
    server = scope.get("server")
    if not server:
        return ""
    home = scope.get("home", True) if module is None else (scope.get("homes") or {}).get(module) in (None, server)
    if not scope.get("enforce"):
        return "" if home else None
    return "&or=(server.eq.%s,server.is.null)" % server if home else "&server=eq.%s" % server


def mine(scope, item_server):
    """Pure, tested. A print-only request (reprint) whose screen maps to `item_server` (None = not mapped):
    is it this robot's? Same rule as queue_filter."""
    scope = scope or LEGACY
    if not scope.get("server"):
        return True
    if not scope.get("enforce") or item_server is None:
        return bool(scope.get("home", True))
    return item_server == scope["server"]


def load_scope():
    """This robot's scope now. No servers.json (404) = LEGACY. Network trouble raises: the caller keeps what it had."""
    return scope_of(get_json(SERVERS_CONF), os.environ.get("COMPUTERNAME", ""), MODULE)


def apply_scope(scope):
    """Point this robot's status / command files at its own folder (see robot_dir)."""
    global STATUS_PATH, COMMAND_PATH
    d = robot_dir(scope, MODULE)
    STATUS_PATH, COMMAND_PATH = "_robot/%s/status.json" % d, "_robot/%s/command.json" % d
REPO = "Nutriobox/Sukhna-Foods-Operations-Dashboard"
DEFAULT_BRANCH = "feat/wip-daily-entry"
VERSION_FILE = os.path.join(HERE, "VERSION.json")
LAST_CMD_FILE = os.path.join(HERE, "last-command.txt")
AUTO_FILE = os.path.join(HERE, "auto-retry.json")
BACKUP_DIR = os.path.join(HERE, "backup")
STAGE_DIR = os.path.join(HERE, "update")
AUTO_MAX = 2
COMMANDS = ("restart", "update", "rollback", "explore", "dry", "netcheck", "calibrate",
            "pause", "resume")   # pause / resume = Stop / Start robot on the FG page (owner 2026-12-23)   # dry = test run (no save) of one challan
DRY_REF = {"wip": r"DASH-WIP-\d+", "sp": r"DASH-SP-\d+", "fg": r"DASH-FG-\d+"}   # fg: 2026-12-15 (no-save check)   # modules whose robot has a test run for a challan ref (2026-12-11)

# box file name -> path in the repo. Only the robot's own files.
FILES = {
    "fg_desktop.py": "pact-worker/fg-desktop/fg_desktop.py",
    "desk_lib.py": "pact-worker/fg-desktop/desk_lib.py",
    "fg_watch.py": "pact-worker/fg-desktop/fg_watch.py",
    "fg_post.py": "pact-worker/fg-desktop/fg_post.py",
    "robot_admin.py": "pact-worker/fg-desktop/robot_admin.py",
    "pact_explore.py": "pact-worker/fg-desktop/pact_explore.py",
    "test_pact_explore.py": "pact-worker/fg-desktop/test_pact_explore.py",
    "test_fg_desktop.py": "pact-worker/fg-desktop/test_fg_desktop.py",
    "test_fg_watch.py": "pact-worker/fg-desktop/test_fg_watch.py",
    "test_robot_admin.py": "pact-worker/fg-desktop/test_robot_admin.py",
    "fg-last-rates.json": "pact-worker/fg-desktop/fg-last-rates.json",
    "fg-shelf-life.json": "pact-worker/fg-shelf-life.json",
    "wip_desktop.py": "pact-worker/fg-desktop/wip_desktop.py",
    "test_wip_desktop.py": "pact-worker/fg-desktop/test_wip_desktop.py",
    "sp_desktop.py": "pact-worker/fg-desktop/sp_desktop.py",
    "test_sp_desktop.py": "pact-worker/fg-desktop/test_sp_desktop.py",
    "fg_reprint.py": "pact-worker/fg-desktop/fg_reprint.py",
    "test_fg_reprint.py": "pact-worker/fg-desktop/test_fg_reprint.py",
    "label_paper.py": "pact-worker/fg-desktop/label_paper.py",
    "test_label_paper.py": "pact-worker/fg-desktop/test_label_paper.py",
    "fg_slip.py": "pact-worker/fg-desktop/fg_slip.py",
    "test_fg_slip.py": "pact-worker/fg-desktop/test_fg_slip.py",
    "fg_receipt_print.py": "pact-worker/fg-desktop/fg_receipt_print.py",
    "test_fg_receipt_print.py": "pact-worker/fg-desktop/test_fg_receipt_print.py",
}
# module -> extra files only that module's folder gets (2026-12-11: the wip robot uses the office robot's
# queue rules, so C:\pact-wip gets the current wip_agent.py; the FG box keeps its own copy untouched).
MODULE_FILES = {"wip": {"wip_agent.py": "pact-worker/wip_agent.py"}}


def files_for(module):
    """Pure, tested. Files the update downloads for a module."""
    return dict(BASE_FILES, **MODULE_FILES.get(module, {}))


BASE_FILES = dict(FILES)   # every module's files; FILES below adds this box's module files
FILES = files_for(MODULE)
TESTS = ["test_fg_desktop", "test_fg_watch", "test_robot_admin", "test_pact_explore", "test_wip_desktop", "test_sp_desktop", "test_fg_reprint", "test_label_paper"]

# Auto-fix: failures that happen while READING PACT's screen, before the lot window's Save & Add.
# Only these note starts are retried, and only when the note does not hit NEVER_RETRY.
AUTO_RETRY_STARTS = (
    "lot window: Batch Number box read as",
    "lot window: Save & Add / Save buttons not read",
    "lot window: grid header 'Quantity' not read",
    "lot window: label ",
    "lot window Manufactury Date shows",
    "lot window Expiry Date shows",
    "Search window did not open",
    "Search window not recognised",
    "Search window: Ok button not read",
    "'Pending List' link not found",
    "Pending List not found",
    "Link Info did not open",
    "Link Info layout not recognised",
    "no Stage entries read in Link Info",
    "Link Info: 'Add Rows' not read",
    "Link Info: no row in the lower grid",
    "Link Info: Ok not read",
    "Link Info still open after Ok",
    "FG Receipt form did not open",
    "menu item 'FG Receipt from Production' not found",
    "'Batch Allocation' label not found",
    "Batch Allocation box:",
    "Batch Allocation: entry",
    "Batch Allocation shows",
    "Narration box not found",
    "Narration shows",
    "UnitCost label not found",
    "FG grid line 1 / Qty cell not found",
)
NEVER_RETRY = ("POSTED?", "by hand", "NOT posted", "not posted", "created", "already", "Stock becomes negative",
               "rate is", "not the challan qty", "Post button", "left open", "stopped mid-run", "app is not open",
               "not armed", "a person")


def now_iso():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


# ---------------- pure helpers (tested) ----------------

# ---- Self-check (owner 2026-12-18 "make the robot fix these problems by itself ... never post twice") ----
# A saved challan whose receipt number is not sure ("to confirm") or a run that ended "POSTED? check PACT" is
# looked up by the robot itself on PACT's posted receipts (item + lot + qty on line 1), never by posting again.
SELF_EXTRA = 3        # receipts past the robot's guess also looked at (DASH-FG-466: 8945, guess was 8943-8944)
SELF_BACK = 3         # receipts BEFORE a "POSTED?" draft number also looked at (DASH-FG-1193, 2026-12-30: after Post
                      # PACT showed its next blank draft 9405, the saved receipt was 9404, the look was 9405-9408)
SELF_TRIES = 2        # self-checks per challan
SELF_AFTER = 90       # s after the run ended before the robot looks (PACT settles, other users' saves land)


def self_check_span(note):
    """Pure, tested. Queue note -> (prefix, first, last) receipt numbers to look at, else None.
    'receipt number to confirm: 26-27/8943-8944' -> ('26-27/', 8943, 8947);
    'POSTED? check PACT: ... {"prefix": "26-27/", "no": "8957", "badge": "Posted"}' -> ('26-27/', 8957, 8960);
    the number of a Draft (PACT's next blank draft after Post) -> from SELF_BACK below it:
    '... {"prefix": "26-27/", "no": "9405", "badge": "Draft"}' -> ('26-27/', 9402, 9408)."""
    n = str(note or "")
    m = re.search(r"receipt number to confirm:\s*(\d{2}-\d{2}/)(\d+)(?:-(\d+))?", n)
    if m:
        lo = int(m.group(2))
        return m.group(1), lo, int(m.group(3) or lo) + SELF_EXTRA
    if n.startswith("POSTED?"):
        m = re.search(r'"prefix":\s*"(\d{2}-\d{2}/)",\s*"no":\s*"(\d+)"(?:,\s*"badge":\s*"(\w*)")?', n)
        if m:
            no = int(m.group(2))
            if no < 1:   # 2027-01-01 DASH-FG-1415: "0" was a misread, not a receipt number
                return None
            lo = max(1, no - SELF_BACK) if (m.group(3) or "").lower() == "draft" else no
            return m.group(1), lo, no + SELF_EXTRA
    return None


def self_check_pick(rows, tries, now_ts):
    """Pure, tested. Queue rows (no receipt number yet) -> the oldest one the robot may look up now, else None:
    a 'to confirm' or 'POSTED?' note with a number to start from, ended SELF_AFTER s ago, fewer than SELF_TRIES looks."""
    ok = []
    for r in rows or []:
        if r.get("pact_doc") or not self_check_span(r.get("note")):
            continue
        if int((tries or {}).get(r.get("ref")) or 0) >= SELF_TRIES:
            continue
        end = str(r.get("finished_at") or r.get("updated_at") or "")
        try:
            t = datetime.datetime.fromisoformat(end.replace("Z", "+00:00")).timestamp()
        except ValueError:
            continue
        if now_ts - t >= SELF_AFTER:
            ok.append(r)
    return min(ok, key=lambda r: r.get("id") or 0) if ok else None


def auto_retryable(note):
    """Pure, tested. True when a failed challan's note is a screen-reading slip before any lot was made."""
    n = str(note or "").strip()
    if n.lower().startswith("auto-retry"):
        n = n.split(":", 1)[1].strip() if ":" in n else ""
    if not n or any(w in n for w in NEVER_RETRY):
        return False
    return any(n.startswith(s) for s in AUTO_RETRY_STARTS)


def auto_note(n, note):
    """Pure, tested. Note the watcher writes when it puts a challan back to pending by itself."""
    return "auto-retry %d of %d (robot tries again by itself) after: %s" % (n, AUTO_MAX, str(note or "")[:300])


def new_command(cmd_doc, last_id):
    """Pure, tested. Dashboard command doc -> (id, cmd) to run now, else None (none / already run / unknown)."""
    if not isinstance(cmd_doc, dict):
        return None
    cid, cmd = str(cmd_doc.get("id") or ""), str(cmd_doc.get("cmd") or "")
    if not cid or cid == (last_id or "") or cmd not in COMMANDS:
        return None
    return cid, cmd


def command_ref(cmd_doc, module):
    """Pure, tested. Challan ref of a "dry" command for this module, else None (never another module's ref)."""
    rx = DRY_REF.get(module)
    ref = str((cmd_doc or {}).get("ref") or "").strip() if isinstance(cmd_doc, dict) else ""
    return ref if rx and re.fullmatch(rx, ref) else None


SAMPLE_LAYOUTS = ("AllSure Label", "FG Label")


def sample_args(cmd_doc, module):
    """Pure, tested. Draft sample test (owner 2026-12-28): a "dry" command that carries
    "sample": {"device": <screen id>, "layout": ..., "count": 1 | 2} runs fg_desktop.py --sample-draft instead of the
    no-save check. FG robot only. -> the extra arguments, None = an ordinary test run, False = a bad request."""
    sm = cmd_doc.get("sample") if isinstance(cmd_doc, dict) else None
    if sm is None:
        return None
    if module != "fg" or not isinstance(sm, dict):
        return False
    dev = str(sm.get("device") or "").strip().lower()
    layout = str(sm.get("layout") or "FG Label")
    try:
        n = int(sm.get("count") or 2)
    except (TypeError, ValueError):
        return False
    if not re.fullmatch(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}", dev) or layout not in SAMPLE_LAYOUTS or n not in (1, 2):
        return False
    return ["--sample-draft", "--sample-device", dev, "--sample-layout", layout, "--sample-count", str(n)]


def netcheck_target(cmd_doc):
    """Pure, tested. Owner 2026-12-21 (screens over Tailscale): a "netcheck" command names a Tailscale address
    (100.64.0.0/10) and a printer port 9100-9110 -> (host, port), else None. Nothing else can be checked."""
    if not isinstance(cmd_doc, dict):
        return None
    host, port = str(cmd_doc.get("host") or "").strip(), cmd_doc.get("port")
    m = re.fullmatch(r"100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})", host)
    try:
        port = int(port)
    except (TypeError, ValueError):
        return None
    if not m or not (64 <= int(m.group(1)) <= 127) or int(m.group(2)) > 255 or int(m.group(3)) > 255:
        return None
    return (host, port) if 9100 <= port <= 9110 else None


def raw_url(sha, repo_path):
    """Pure, tested."""
    return "https://raw.githubusercontent.com/%s/%s/%s" % (REPO, sha, repo_path)


def short(sha):
    return str(sha or "")[:7]


# ---------------- storage ----------------

def _js():
    os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, ".env.local"))
    if HERE not in sys.path:
        sys.path.insert(0, HERE)
    import jobs_sync as js   # reads the env file when imported
    return js


def put_json(path, doc):
    js = _js()
    req = urllib.request.Request(
        "%s/storage/v1/object/%s/%s" % (js.SB_URL, BUCKET, path), data=json.dumps(doc).encode("utf-8"),
        method="POST", headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY,
                                "Content-Type": "application/json", "x-upsert": "true", "Cache-Control": "no-cache"})
    urllib.request.urlopen(req, timeout=20).read()


def get_json(path):
    js = _js()
    req = urllib.request.Request("%s/storage/v1/object/%s/%s?t=%d" % (js.SB_URL, BUCKET, path, time.time()),
                                 headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY})
    try:
        return json.loads(urllib.request.urlopen(req, timeout=20).read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        if e.code in (400, 404):
            return None
        raise


# ---------------- downloads ----------------

def fetch(url, timeout=60):
    """GET url -> bytes. 2026-12-10 Lightsail box: Python's SSL check failed for api.github.com
    (CERTIFICATE_VERIFY_FAILED: that Windows had not fetched GitHub's root certificate yet). Then
    Windows' own downloader (PowerShell Invoke-WebRequest) is used; it gets missing roots by itself."""
    req = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json", "User-Agent": "pact-fg-robot"})
    try:
        return urllib.request.urlopen(req, timeout=timeout).read()
    except urllib.error.URLError as e:
        if "CERTIFICATE_VERIFY_FAILED" not in str(e) or os.name != "nt":
            raise
    tmp = os.path.join(HERE, "dl-%d.tmp" % os.getpid())
    try:
        ps = ("$ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol='Tls12'; "
              "Invoke-WebRequest -UseBasicParsing -Headers @{'User-Agent'='pact-fg-robot'} -Uri '%s' -OutFile '%s'"
              % (url.replace("'", "''"), tmp))
        r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], capture_output=True,
                           text=True, timeout=timeout + 30, creationflags=0x08000000)
        if r.returncode != 0 or not os.path.exists(tmp):
            raise RuntimeError("download failed: %s %s" % (url, (r.stderr or r.stdout or "")[-300:]))
        return open(tmp, "rb").read()
    finally:
        try:
            os.remove(tmp)
        except OSError:
            pass


# ---------------- version / status ----------------

def branch():
    try:
        b = open(os.path.join(HERE, "update-branch.txt"), encoding="utf-8").read().strip()
        if re.fullmatch(r"[A-Za-z0-9._/-]{1,100}", b):
            return b
    except OSError:
        pass
    return DEFAULT_BRANCH


def md5_of(name):
    try:
        return hashlib.md5(open(os.path.join(HERE, name), "rb").read()).hexdigest()
    except OSError:
        return ""


def version():
    try:
        v = json.load(open(VERSION_FILE, encoding="utf-8"))
    except (OSError, ValueError):
        v = {}
    v["fg_desktop_md5"] = md5_of("fg_desktop.py")[:8]
    v.setdefault("sha", "")
    v.setdefault("branch", branch())
    return v


def latest_sha():
    d = json.loads(fetch("https://api.github.com/repos/%s/commits/%s" % (REPO, branch()), timeout=30).decode("utf-8"))
    return d["sha"], ((d.get("commit") or {}).get("committer") or {}).get("date")


# ---------------- update ----------------

def _say(log, m):
    try:
        log(m)
    except Exception:
        pass


def stage_files(sha, log):
    d = os.path.join(STAGE_DIR, short(sha))
    if os.path.isdir(d):
        shutil.rmtree(d, ignore_errors=True)
    os.makedirs(d)
    for name, rp in FILES.items():
        data = fetch(raw_url(sha, rp))
        if len(data) < 20:
            raise RuntimeError("%s from GitHub is empty" % name)
        open(os.path.join(d, name), "wb").write(data)
    # the tests import these from the robot folder; copy them in so the staged copy is complete
    for extra in ("jobs_sync.py", "wip_agent.py"):
        if extra not in FILES and os.path.exists(os.path.join(HERE, extra)):
            shutil.copy2(os.path.join(HERE, extra), os.path.join(d, extra))
    _say(log, "update: %d files downloaded for %s" % (len(FILES), short(sha)))
    return d


def check_stage(d, py, log):
    for name in FILES:
        p = os.path.join(d, name)
        if name.endswith(".py"):
            py_compile.compile(p, doraise=True, cfile=os.path.join(d, "__chk__.pyc"))
        elif name.endswith(".json"):
            json.load(open(p, encoding="utf-8"))
    r = subprocess.run([py, "-m", "unittest"] + TESTS, cwd=d, capture_output=True, text=True, timeout=300,
                       creationflags=0x08000000)
    tail = (r.stderr or r.stdout or "").strip().splitlines()[-1:] or [""]
    if r.returncode != 0:
        raise RuntimeError("robot tests failed on the new code: %s" % (r.stderr or r.stdout or "")[-600:])
    _say(log, "update: checks passed (%s)" % tail[0])


def backup(label):
    d = os.path.join(BACKUP_DIR, time.strftime("%Y%m%d-%H%M%S") + "-" + label)
    os.makedirs(d, exist_ok=True)
    for name in list(FILES) + ["VERSION.json"]:
        p = os.path.join(HERE, name)
        if os.path.exists(p):
            shutil.copy2(p, os.path.join(d, name))
    return d


def restore(d):
    for name in os.listdir(d):
        shutil.copy2(os.path.join(d, name), os.path.join(HERE, name))
    if not os.path.exists(os.path.join(d, "VERSION.json")) and os.path.exists(VERSION_FILE):
        os.remove(VERSION_FILE)


def latest_backup():
    if not os.path.isdir(BACKUP_DIR):
        return None
    ds = sorted(x for x in os.listdir(BACKUP_DIR) if os.path.isdir(os.path.join(BACKUP_DIR, x)))
    return os.path.join(BACKUP_DIR, ds[-1]) if ds else None


def self_check(py):
    r = subprocess.run([py, os.path.join(HERE, "fg_watch.py"), "--check"], cwd=HERE, capture_output=True,
                       text=True, timeout=120, creationflags=0x08000000)
    if r.returncode != 0 or '"ok": true' not in (r.stdout or ""):
        raise RuntimeError("new watcher does not start: %s" % (r.stderr or r.stdout or "no answer to --check")[-400:])


def do_update(py, log):
    """-> (ok, message). On ok the caller restarts the watcher."""
    sha, when = latest_sha()
    cur = version().get("sha") or ""
    if cur == sha:
        return False, "already up to date (%s)" % short(sha)
    d = stage_files(sha, log)
    try:
        check_stage(d, py, log)
        bk = backup(short(cur) or "before-" + short(sha))
        try:
            for name in FILES:
                shutil.copy2(os.path.join(d, name), os.path.join(HERE, name))
            json.dump({"sha": sha, "branch": branch(), "commit_date": when, "installed_at": now_iso()},
                      open(VERSION_FILE, "w", encoding="utf-8"))
            self_check(py)
        except Exception:
            restore(bk)
            shutil.rmtree(bk, ignore_errors=True)   # same files as now: not a roll-back point
            raise
    finally:
        shutil.rmtree(d, ignore_errors=True)
    return True, "updated %s -> %s (backup %s)" % (short(cur) or "?", short(sha), os.path.basename(bk))


def do_rollback(py, log):
    bk = latest_backup()
    if not bk:
        return False, "no backup to roll back to"
    restore(bk)
    self_check(py)
    shutil.move(bk, bk + "-used")
    return True, "rolled back to %s" % (version().get("sha", "")[:7] or os.path.basename(bk))


# ---------------- auto-retry bookkeeping ----------------

def auto_counts():
    try:
        return json.load(open(AUTO_FILE, encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def auto_bump(ref):
    c = auto_counts()
    c[ref] = int(c.get(ref) or 0) + 1
    if len(c) > 300:   # keep the file small
        c = dict(list(c.items())[-200:])
    json.dump(c, open(AUTO_FILE, "w", encoding="utf-8"))
    return c[ref]
