"""Server side of the screen sticker plan, step 5 "file goes to that screen" (owner 2026-12-17 "Yes, build it").

PACT prints a sticker to a driver printer whose port is a FILE (TE244-FG -> C:\\pact-screen-print\\out\\TE244-FG\\
fg-sticker.prn, step 4). This watcher sees that file being written and, once Windows has finished writing it,
uploads the exact bytes to Storage fg-robot/_screen-print/out/<screen>/<stamp>-<printer>.prn. The office PC's
screen print agent moves it, unchanged, into that screen's inbox, and the screen prints it (step 6).

It only READS the out folder and WRITES to Storage. It never touches PACT, the FG robot or any printer.
On its first start it remembers the file as it is (the old test print) and sends only later prints.

    python screen_out_watch.py           # run forever (looks every 2 s)
Settings (environment): JOBS_SYNC_ENV (default C:\\pact-fg\\.env.local), SCREEN_OUT (default C:\\pact-screen-print\\out)
"""
import datetime
import json
import os
import sys
import time
import traceback
import urllib.request

OUT = os.environ.get("SCREEN_OUT", r"C:\pact-screen-print\out")
# driver printer folder -> the screen that gets its prints. Step 4 (owner 2026-12-18): every folder under OUT is a
# driver printer (TE244-FG, TE244-FG-BIG, TE244-FG-SMALL, ...); all go to the one test screen for now.
DEFAULT_SCREEN = os.environ.get("SCREEN_FOR_TE244_FG", "lenovo-laptop")


def routes():
    try:
        return {n: DEFAULT_SCREEN for n in sorted(os.listdir(OUT)) if os.path.isdir(os.path.join(OUT, n))}
    except OSError:
        return {}
FILE = "fg-sticker.prn"
STATE = os.path.join(os.path.dirname(OUT.rstrip("\\/")) or OUT, "watch-state.json")
LOG = os.path.join(os.path.dirname(OUT.rstrip("\\/")) or OUT, "watch.log")
BUCKET = "fg-robot"
TICK_S = 2
STABLE_TICKS = 2          # same size and time for this many looks = Windows finished writing


def log(*a):
    line = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S") + "  " + " ".join(str(x) for x in a)
    print(line, flush=True)
    try:
        with open(LOG, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass


def sig(path):
    try:
        st = os.stat(path)
        return [int(st.st_mtime_ns), st.st_size]
    except OSError:
        return None


def readable(path):
    """True when no one is writing the file any more (the spooler holds it open while printing)."""
    try:
        with open(path, "rb+"):
            return True
    except OSError:
        return False


def load_state():
    try:
        return json.load(open(STATE, encoding="utf-8"))
    except Exception:
        return {}


def save_state(s):
    tmp = STATE + ".tmp"
    json.dump(s, open(tmp, "w", encoding="utf-8"), indent=1)
    os.replace(tmp, STATE)


def upload(js, key, data):
    req = urllib.request.Request("%s/storage/v1/object/%s/%s" % (js.SB_URL, BUCKET, key), data=data, method="POST",
                                 headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY,
                                          "Content-Type": "application/octet-stream", "x-upsert": "true"})
    urllib.request.urlopen(req, timeout=120).read()


def main():
    os.environ.setdefault("JOBS_SYNC_ENV", r"C:\pact-fg\.env.local")
    here = os.path.dirname(os.path.abspath(__file__))
    for p in (r"C:\pact-fg", here, os.path.join(here, "..")):
        if p not in sys.path:
            sys.path.append(p)
    import jobs_sync as js
    if not (js.SB_URL and js.SB_KEY):
        raise SystemExit("no Supabase settings (JOBS_SYNC_ENV)")
    if os.name == "nt":   # one copy only, or a print could be sent twice
        import ctypes
        ctypes.windll.kernel32.CreateMutexW(None, True, "Global\\SukhnaScreenOutWatch")
        if ctypes.windll.kernel32.GetLastError() == 183:
            log("another screen out watcher is already running: this one stops")
            time.sleep(600)
            return
    state = load_state()
    seen = {}                            # folder -> [sig, looks]
    started = False
    while True:
        rt = routes()
        new = [f for f in rt if f not in state]
        for folder in new:               # a folder seen for the first time: the file now there is old, never send it
            state[folder] = sig(os.path.join(OUT, folder, FILE))
        if new:
            save_state(state)
        if not started or new:
            log("screen out watcher %s:" % ("start" if not started else "new printer folder"), ", ".join("%s -> %s" % kv for kv in rt.items()))
            started = True
        for folder, screen in rt.items():
            try:
                path = os.path.join(OUT, folder, FILE)
                s = sig(path)
                if not s or s == state.get(folder):
                    seen.pop(folder, None)
                    continue
                last = seen.get(folder)
                looks = last[1] + 1 if last and last[0] == s else 1
                seen[folder] = [s, looks]
                if looks < STABLE_TICKS or not readable(path):
                    continue
                data = open(path, "rb").read()
                if sig(path) != s:
                    continue             # written again while reading: next look
                stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
                key = "_screen-print/out/%s/%s-%s.prn" % (screen, stamp, folder)
                upload(js, key, data)
                state[folder] = s
                save_state(state)
                seen.pop(folder, None)
                n = data.count(b"\nPRINT ") + data.startswith(b"PRINT ")
                log("%s: sent %d bytes (%d sticker print command(s)) to %s as %s" % (folder, len(data), n, screen, key))
            except Exception:
                log(folder, "error:", traceback.format_exc().strip().splitlines()[-1])
        time.sleep(TICK_S)


if __name__ == "__main__":
    main()
