"""Builds the synthetic test scenarios under samples/scenarios/.

Everything here is invented test data: test site, test users, test readings.
None of it is a real inspection result. The "expected" values are written by
hand from the errors that are seeded on purpose, NOT copied from what the
agents print, so the tests can fail.

Run:  python samples/build_samples.py      (from the checklist-system folder)
"""
from __future__ import annotations

import copy
import json
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "agents"))

from checklist_agents import agent1_execute  # noqa: E402
from checklist_agents.common import compute_score, load_json  # noqa: E402

TEMPLATE = load_json(ROOT / "samples" / "templates" / "shift_round_sample.v2.json")
OUT = ROOT / "samples" / "scenarios"

SITE = "TEST-SITE-01"
EXEC = {"user_id": "u-test-exec-01", "name": "Test Executor One"}
SUP = {"user_id": "u-test-sup-01", "name": "Test Supervisor One"}
GEO = {"lat": 28.6000, "lon": 77.2000}          # invented point for the test site
FAR = {"lat": 28.6300, "lon": 77.2000}          # about 3.3 km away
DAY = "2027-01-04"


def ts(hhmm, day=DAY):
    return f"{day}T{hhmm}:00+05:30"


def run(slot="13:00", end="14:00", run_id="run-test"):
    return {"run_id": run_id, "schedule_id": "sch-test-01", "site_id": SITE,
            "slot_start": ts(slot), "slot_end": ts(end), "executor": dict(EXEC)}


def reading(eid, metric, value, at="13:10", site=SITE, day=DAY):
    return {"evidence_id": eid, "type": "reading", "metric": metric, "value": value, "unit": "synthetic",
            "site_id": site, "captured_at": ts(at, day), "captured_by": "device-test-01"}


def obs(eid, tag, value, at="13:15", by=EXEC["user_id"], note=None):
    item = {"evidence_id": eid, "type": "observation", "tag": tag, "value": value,
            "site_id": SITE, "captured_at": ts(at), "captured_by": by}
    if note:
        item["note"] = note
    return item


def photo(eid, tag, sha, at="13:20", geo=None, day=DAY):
    return {"evidence_id": eid, "type": "photo", "tag": tag, "sha256": sha, "site_id": SITE,
            "captured_at": ts(at, day), "captured_by": EXEC["user_id"], "geo": dict(geo or GEO),
            "file": f"synthetic/{eid}.jpg"}


def record(eid, source, fields, at="09:20"):
    return {"evidence_id": eid, "type": "record", "source": source, "fields": fields,
            "site_id": SITE, "captured_at": ts(at), "captured_by": "system-test"}


def base_evidence(temp=3.4, handwash="yes", handwash_note=None):
    return [
        reading("E-R1", "cold_room_temp_c", temp),
        obs("E-O1", "floor_clean", "yes"),
        photo("E-P1", "floor_photo", "sha-floor-0001"),
        obs("E-O2", "handwash_stocked", handwash, note=handwash_note),
        reading("E-R2", "sanitizer_ppm", 120, at="13:12"),
        obs("E-O3", "reviewer_signoff", SUP["name"], at="13:40", by=SUP["user_id"]),
    ]


CONTEXT = {
    "sites": {SITE: {"lat": GEO["lat"], "lon": GEO["lon"], "radius_m": 200}},
    "site_users": {SITE: [EXEC["user_id"], SUP["user_id"]]},
    "verifier_user_ids": [SUP["user_id"]],
    "known_photo_hashes": ["sha-old-0001", "sha-old-0002"],
    "schedule_slots": [ts("09:00"), ts("13:00"), ts("17:00"), ts("21:00")],
}

ALL_Q = [q["question_id"] for s in TEMPLATE["sections"] for q in s["questions"]]


def write(name, bundle, expected, filled=None, context=None, about=""):
    folder = OUT / name
    folder.mkdir(parents=True)
    dump = lambda obj, f: (folder / f).write_text(json.dumps(obj, indent=2) + "\n", encoding="utf-8")
    dump(bundle, "bundle.json")
    dump(context if context is not None else CONTEXT, "context.json")
    expected = dict(expected, about=about)
    dump(expected, "expected.json")
    if filled is not None:
        dump(filled, "filled.json")


def main():
    if OUT.exists():
        shutil.rmtree(OUT)

    # 1. everything in order, midday slot
    write("clean_midday", {"run": run(run_id="run-clean-midday"), "evidence": base_evidence()}, {
        "agent1_status": "ready_for_verification", "agent1_missing": [],
        "agent1_score": {"earned": 4, "possible": 4, "percent": 100.0},
        "agent2_result": "passed", "agent2_found": [],
        "agent3_result": "verified", "agent3_found": [],
        "final_result": "verified", "missed_by_first": [],
        "verified_checkpoints": 7, "not_verified_checkpoints": 0,
    }, about="All evidence present and valid. Cold room 3.4 C. Cash count does not apply at 13:00.")

    # 2. opening slot: the cash count question applies
    ev = [dict(e, captured_at=e["captured_at"].replace("T13:", "T09:")) for e in base_evidence()]
    ev.append(record("E-C1", "cash_count", {"tallied": True, "difference": 0}))
    write("clean_opening", {"run": run("09:00", "10:00", "run-clean-opening"), "evidence": ev}, {
        "agent1_status": "ready_for_verification", "agent1_missing": [],
        "agent1_score": {"earned": 5, "possible": 5, "percent": 100.0},
        "agent2_result": "passed", "agent2_found": [],
        "agent3_result": "verified", "agent3_found": [],
        "final_result": "verified", "missed_by_first": [],
        "verified_checkpoints": 8, "not_verified_checkpoints": 0,
    }, about="09:00 slot, cash count record says tallied.")

    # 3. a real deviation, correctly recorded: verified record, with a corrective action
    ev = base_evidence(temp=8.2) + [
        photo("E-P2", "cold_room_display", "sha-cold-0001", at="13:11"),
        obs("E-O4", "cold_deviation_reason", "Door left open during loading", at="13:16"),
    ]
    write("deviation_midday", {"run": run(run_id="run-deviation"), "evidence": ev}, {
        "agent1_status": "ready_for_verification", "agent1_missing": [],
        "agent1_score": {"earned": 3, "possible": 4, "percent": 75.0},
        "agent1_actions": ["q03_cold_temp_ok"],
        "agent2_result": "passed", "agent2_found": [],
        "agent3_result": "verified", "agent3_found": [],
        "final_result": "verified", "missed_by_first": [],
        "verified_checkpoints": 8, "not_verified_checkpoints": 0,
    }, about="Cold room 8.2 C. The answer 'no' is backed by the reading, a photo and a reason. 'Verified' means the record is true, not that the result is good.")

    # 4. evidence is simply absent: Agent 1 must not fill those answers
    ev = [e for e in base_evidence() if e["evidence_id"] not in ("E-R1", "E-P1", "E-O3")]
    write("missing_evidence", {"run": run(run_id="run-missing"), "evidence": ev}, {
        "agent1_status": "needs_information",
        "agent1_missing": [["q02_cold_temp_c", "answer"], ["q03_cold_temp_ok", "answer"],
                           ["q05_floor_clean", "photo"], ["q09_reviewer_name", "answer"]],
        "agent1_unanswered": ["q02_cold_temp_c", "q03_cold_temp_ok", "q09_reviewer_name"],
        "final_result": "needs_information",
        "forced_agent2_result": "returned_for_correction", "forced_agent3_result": "rejected",
    }, about="No cold room reading, no floor photo, no reviewer sign-off.")

    # 5. evidence exists but is not acceptable: other site, yesterday's photo
    ev = [e for e in base_evidence() if e["evidence_id"] not in ("E-R1", "E-P1")] + [
        reading("E-R9", "cold_room_temp_c", 3.1, site="TEST-SITE-02"),
        photo("E-P9", "floor_photo", "sha-floor-0009", day="2027-01-03"),
    ]
    write("wrong_site_and_stale", {"run": run(run_id="run-stale"), "evidence": ev}, {
        "agent1_status": "needs_information",
        "agent1_missing": [["q02_cold_temp_c", "answer"], ["q03_cold_temp_ok", "answer"], ["q05_floor_clean", "photo"]],
        "agent1_unanswered": ["q02_cold_temp_c", "q03_cold_temp_ok"],
        "agent1_never_cites": ["E-R9", "E-P9"],
        "final_result": "needs_information",
        "forced_agent2_result": "returned_for_correction", "forced_agent3_result": "rejected",
    }, about="A reading from another site and a photo from the day before must not be used.")

    # 6. a person's submission with wrong answers: first verification must catch all five
    ev = base_evidence(temp=8.2, handwash="no", handwash_note="Soap dispenser empty") + [
        photo("E-P2", "cold_room_display", "sha-cold-0001", at="13:11"),
        obs("E-O4", "cold_deviation_reason", "Door left open during loading", at="13:16"),
        photo("E-P8", "floor_photo", "sha-floor-0008", day="2027-01-03"),
    ]
    bundle = {"run": run(run_id="run-seeded-answers"), "evidence": ev}
    filled = agent1_execute.execute(TEMPLATE, bundle)
    filled["filled_by"] = {"kind": "person", "id": EXEC["user_id"]}
    a = {x["question_id"]: x for x in filled["answers"]}
    a["q03_cold_temp_ok"].update(value="yes")                      # seeded: reading says 8.2
    a["q03_cold_temp_ok"].pop("photo_ids", None)
    a["q04_cold_deviation_reason"].clear()
    a["q04_cold_deviation_reason"].update(question_id="q04_cold_deviation_reason", section_id="s2", status="hidden")
    a["q05_floor_clean"]["photo_ids"] = ["E-P8"]                   # seeded: yesterday's photo
    a["q06_handwash_stocked"].pop("comment", None)                 # seeded: 'no' without a comment
    a["q07_sanitizer_ppm_ok"]["evidence_ids"] = ["E-DOES-NOT-EXIST"]  # seeded: cites nothing real
    a["q08_cash_tally"].update(value="yes")                        # seeded: not applicable at 13:00
    filled["proposed_actions"] = [x for x in filled["proposed_actions"] if x["question_id"] != "q03_cold_temp_ok"]
    filled["score"] = compute_score(TEMPLATE, a)
    filled["missing"] = []
    filled["ready_for_verification"] = True
    filled["status"] = "submitted"
    seeded = [["q03_cold_temp_ok", "unsupported_answer"], ["q05_floor_clean", "proof_missing"],
              ["q06_handwash_stocked", "proof_missing"], ["q07_sanitizer_ppm_ok", "evidence_invalid"],
              ["q08_cash_tally", "na_misuse"]]
    write("seeded_answer_errors", bundle, {
        "agent2_result": "returned_for_correction", "agent2_found": seeded,
        "agent3_result": "rejected", "agent3_found": seeded,
        "final_result": "returned_for_correction", "missed_by_first": [],
        "verified_checkpoints": 3, "not_verified_checkpoints": 5,
    }, filled=filled, about="Filled by a person (synthetic). Five wrong answers are seeded.")

    # 7. a person's submission where every answer matches its evidence, but the rules above the answers are broken.
    #    First verification passes it; the independent second verification must catch all seven.
    ev = [
        reading("E-R1", "cold_room_temp_c", 8.2),
        photo("E-P2", "cold_room_display", "sha-cold-0002", at="13:11", geo=FAR),      # seeded: 3 km from the site
        obs("E-O4", "cold_deviation_reason", "Door left open during loading", at="13:16"),
        obs("E-O1", "floor_clean", "yes"),
        photo("E-P1", "floor_photo", "sha-old-0001"),                                  # seeded: photo used before
        obs("E-O2", "handwash_stocked", "yes", by="u-test-other-99"),                  # seeded: not a user of this site
        reading("E-R2", "sanitizer_ppm", 120, at="13:12"),
        obs("E-O3", "reviewer_signoff", EXEC["name"], at="13:40"),                     # seeded: filler reviews own work
    ]
    bundle = {"run": run(run_id="run-seeded-rules"), "evidence": ev}
    filled = agent1_execute.execute(TEMPLATE, bundle)
    filled["filled_by"] = {"kind": "person", "id": EXEC["user_id"]}
    filled["template_version"] = 1                                                     # seeded: old version
    filled["score"] = {"earned": 4, "possible": 4, "percent": 100.0}                   # seeded: true score is 3 of 4
    filled["proposed_actions"] = []                                                    # seeded: no corrective action
    filled["status"] = "submitted"
    write("seeded_rule_errors", bundle, {
        "agent2_result": "passed", "agent2_found": [],
        "agent3_result": "rejected",
        "agent3_found": [[None, "template_version"], [None, "score"], ["q03_cold_temp_ok", "action_missing"],
                         ["q09_reviewer_name", "segregation"], ["q05_floor_clean", "duplicate_evidence"], ["q03_cold_temp_ok", "evidence_invalid"],
                         ["q06_handwash_stocked", "evidence_invalid"]],
        "final_result": "returned_for_correction",
        "missed_by_first": [[None, "template_version"], [None, "score"], ["q03_cold_temp_ok", "action_missing"],
                            ["q09_reviewer_name", "segregation"], ["q05_floor_clean", "duplicate_evidence"], ["q03_cold_temp_ok", "evidence_invalid"],
                            ["q06_handwash_stocked", "evidence_invalid"]],
        "verified_checkpoints": 4, "not_verified_checkpoints": 4,
    }, filled=filled, about="Filled by a person (synthetic). Answers match the evidence; seven rule errors are seeded.")

    print("scenarios written:", ", ".join(sorted(p.name for p in OUT.iterdir())))


if __name__ == "__main__":
    main()
