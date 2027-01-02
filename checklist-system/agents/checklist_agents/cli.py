"""Command line: run one scenario, or all of them, and print a short result table.

  python -m checklist_agents.cli                      all scenarios
  python -m checklist_agents.cli clean_midday         one scenario, full JSON
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

from .pipeline import run_scenario

ROOT = Path(__file__).resolve().parents[2]
TEMPLATE = ROOT / "samples" / "templates" / "shift_round_sample.v2.json"
SCENARIOS = ROOT / "samples" / "scenarios"


def main(argv):
    if len(argv) > 1:
        print(json.dumps(run_scenario(SCENARIOS / argv[1], TEMPLATE), indent=2, ensure_ascii=False))
        return 0
    print(f"{'scenario':28} {'filled by':9} {'agent 1':22} {'agent 2':24} {'agent 3':9} {'final':24} missed by 2")
    for folder in sorted(p for p in SCENARIOS.iterdir() if p.is_dir()):
        r = run_scenario(folder, TEMPLATE)
        a1 = r["filled"]["status"] if r["filled_by"] == "agent1" else "-"
        a2 = r["first"]["result"] if r["first"] else "not run"
        a3 = r["second"]["result"] if r["second"] else "not run"
        missed = len(r["final"].get("missed_by_first_verification", []))
        print(f"{folder.name:28} {r['filled_by']:9} {a1:22} {a2:24} {a3:9} {r['final']['final_result']:24} {missed}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
