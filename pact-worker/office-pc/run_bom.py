"""Office-PC Ideal refresh (owner 2026-12-29 "fixed it"): runs bom_sync.py with the same settings as run_receipts.py,
so products added in PACT after 19 Dec get their Ideal WIP / Ideal FG on the dashboard (the AWS box that did this is
off). bom_sync.py reads PACT's Bill Of Materials only (behind lib/pact-web-guard.js, signs out after) and writes only
the Supabase table pact_bom_ideal. Usage: python run_bom.py --dry | --once"""
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PW = r"C:\Users\Admin\Documents\GitHub\Sukhna-Foods-Operations-Dashboard\pact-worker"


def bom_env():
    env = dict(os.environ)
    for name in (".env.local", ".env"):
        for line in open(os.path.join(PW, name), encoding="utf-8"):
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k, v = k.strip(), v.strip().strip('"').strip("'")
            if k.startswith("WIP_") or k == "DRY_RUN":
                continue
            env.setdefault(k, v)
    env["NODE_PATH"] = os.path.join(PW, "node_modules")
    env["JOBS_SYNC_ENV"] = os.path.join(HERE, "none.env")
    env["JOBS_SYNC_LOG_DIR"] = os.path.join(HERE, "logs")
    env["PMR_WEB_OUT"] = os.path.join(HERE, "logs", "bom-last")
    env["BOM_STATE_FILE"] = os.path.join(HERE, "logs", "bom_tried.json")
    # Owner 2026-12-29 "I want to daily fetch the BOM Master automatically": every product made in the last 90 days has
    # its BOM read again once a day (a row older than 20 h is re-read), new products within 30 min; 40 BOMs per run.
    env.setdefault("BOM_DAYS", "90")
    env.setdefault("BOM_REFRESH_HOURS", "20")
    return env


def run(args, timeout=1700):
    p = subprocess.run([sys.executable, os.path.join(HERE, "bom_sync.py")] + list(args), cwd=HERE, env=bom_env(),
                       capture_output=True, text=True, timeout=timeout)
    return p.returncode, (p.stdout or "") + (p.stderr or "")


if __name__ == "__main__":
    code, out = run(sys.argv[1:] or ["--dry"])
    print(out[-6000:])
    sys.exit(code)
