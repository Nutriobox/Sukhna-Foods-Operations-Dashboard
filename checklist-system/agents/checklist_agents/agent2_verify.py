"""Agent 2 - First Verification.

Checks every answer of a filled checklist against the evidence it cites.
It does not care who filled the checklist (Agent 1 or a person).
Anything wrong or missing comes back as a discrepancy for correction.

Scope: answers and their supporting evidence. Template version, score,
actions, duplicate evidence and separation of duties are Agent 3's job.
"""
from __future__ import annotations

from .common import (applicable_in_slot, choice_values, is_visible, iter_questions,
                     parse_ts, proof_needed, evidence_window)
from .rules import derive

AGENT = "agent2_first_verification"


def _disc(qid, category, message, severity="blocking", expected=None, found=None):
    d = {"question_id": qid, "category": category, "severity": severity, "message": message}
    if expected is not None:
        d["expected"] = expected
    if found is not None:
        d["found"] = found
    return d


def _check_evidence_item(qid, item, run, out):
    if item.get("site_id") != run["site_id"]:
        out.append(_disc(qid, "evidence_invalid",
                         f"evidence {item['evidence_id']} is from site {item.get('site_id')}, not {run['site_id']}"))
    start, end = evidence_window(run)
    ts = parse_ts(item["captured_at"])
    if not (start <= ts <= end):
        out.append(_disc(qid, "evidence_invalid",
                         f"evidence {item['evidence_id']} was captured at {item['captured_at']}, outside the run window"))


def verify(template, filled, bundle):
    run = bundle["run"]
    evidence = bundle["evidence"]
    ev_by_id = {e["evidence_id"]: e for e in evidence}
    by_id = {a["question_id"]: a for a in filled.get("answers", [])}
    out = []
    checked = 0

    for _, q in iter_questions(template):
        qid = q["question_id"]
        ans = by_id.get(qid)
        if ans is None:
            out.append(_disc(qid, "structure", "question is missing from the filled checklist"))
            continue
        checked += 1
        status = ans.get("status")
        visible = is_visible(q, by_id)
        applicable = applicable_in_slot(q, run)

        if not visible:
            if status == "answered":
                out.append(_disc(qid, "visibility", "question is answered but its show_if condition is not met"))
            continue
        if status == "hidden" and applicable:
            out.append(_disc(qid, "visibility", "question is marked hidden but its show_if condition is met"))
            continue

        if not applicable:
            if "na" in choice_values(q) and not (status == "answered" and ans.get("value") == "na"):
                out.append(_disc(qid, "na_misuse", "question does not apply in this slot; the answer must be N/A",
                                 expected="na", found=ans.get("value")))
            continue
        if q.get("applicable_slots") and status == "answered" and ans.get("value") == "na":
            out.append(_disc(qid, "na_misuse", "N/A is used in a slot where the question applies", found="na"))
            continue

        if status != "answered":
            sev = "blocking" if q.get("mandatory") else "warning"
            out.append(_disc(qid, "missing_answer", "no answer: " + str(ans.get("reason", "not answered")), sev))
            continue

        value = ans.get("value")
        if q.get("choices") and value not in choice_values(q):
            out.append(_disc(qid, "invalid_value", "answer is not one of the template choices", found=value))
            continue
        if q["type"] == "number" and not isinstance(value, (int, float)):
            out.append(_disc(qid, "invalid_value", "answer must be a number", found=value))
            continue

        for eid in ans.get("evidence_ids", []):
            item = ev_by_id.get(eid)
            if item is None:
                out.append(_disc(qid, "evidence_invalid", f"cited evidence {eid} does not exist"))
            else:
                _check_evidence_item(qid, item, run, out)

        supported = derive(q, evidence, run)
        if supported["status"] != "answered":
            out.append(_disc(qid, "unsupported_answer", "answer has no valid supporting evidence: " + supported["reason"],
                             found=value))
        elif supported["value"] != value:
            out.append(_disc(qid, "unsupported_answer", "answer does not match the evidence (" + supported["basis"] + ")",
                             expected=supported["value"], found=value))

        if proof_needed(q, value, "comment") and not str(ans.get("comment") or "").strip():
            out.append(_disc(qid, "proof_missing", "a comment is required for this answer"))
        if proof_needed(q, value, "photo"):
            tag = q.get("proof", {}).get("photo_tag", qid)
            photos = [ev_by_id.get(p) for p in ans.get("photo_ids", [])]
            tagged = [p for p in photos if p and p["type"] == "photo" and p.get("tag") == tag]
            start, end = evidence_window(run)
            good = [p for p in tagged if p.get("site_id") == run["site_id"] and start <= parse_ts(p["captured_at"]) <= end]
            if not good:
                why = "the attached photo is from another site or time" if tagged else "no photo is attached"
                out.append(_disc(qid, "proof_missing", "a photo is required for this answer: " + why))

    blocking = [d for d in out if d["severity"] == "blocking"]
    return {
        "agent": AGENT,
        "run_id": filled.get("run_id"),
        "checked_questions": checked,
        "discrepancies": out,
        "result": "returned_for_correction" if blocking else "passed",
    }
