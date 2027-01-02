"""Agent 1 - Checklist Execution.

Reads an assigned template and an evidence bundle, and prepares a filled
checklist for verification.

Hard rule: an answer is written only when valid evidence supports it.
When evidence is absent the question is listed under "missing" and the
checklist is marked not ready. Nothing is guessed.
"""
from __future__ import annotations

from .common import (applicable_in_slot, choice_values, compute_score, is_visible,
                     iter_questions, proof_needed)
from .rules import derive, find_photo

AGENT = "agent1_execution"


def execute(template, bundle):
    run = bundle["run"]
    evidence = bundle["evidence"]
    answers = []
    by_id = {}
    missing = []
    actions = []
    mandatory = [q["question_id"] for _, q in iter_questions(template) if q.get("mandatory")]

    for section, q in iter_questions(template):
        qid = q["question_id"]
        entry = {"question_id": qid, "section_id": section["section_id"]}

        if not is_visible(q, by_id):
            entry.update(status="hidden", basis="show_if condition not met")
        elif not applicable_in_slot(q, run):
            if "na" in choice_values(q):
                entry.update(status="answered", value="na", evidence_ids=[],
                             basis=f"question applies only in slots {q['applicable_slots']}")
            else:
                entry.update(status="hidden", basis="not applicable in this slot")
        else:
            found = derive(q, evidence, run)
            if found["status"] != "answered":
                entry.update(status="missing_evidence", reason=found["reason"])
                missing.append({"question_id": qid, "mandatory": bool(q.get("mandatory")),
                                "what": "answer", "reason": found["reason"]})
            elif q.get("choices") and found["value"] not in choice_values(q):
                reason = f"evidence value {found['value']!r} is not one of the allowed choices"
                entry.update(status="missing_evidence", reason=reason)
                missing.append({"question_id": qid, "mandatory": bool(q.get("mandatory")),
                                "what": "answer", "reason": reason})
            else:
                entry.update(status="answered", value=found["value"], evidence_ids=list(found["evidence_ids"]),
                             basis=found["basis"])
                if found.get("comment"):
                    entry["comment"] = found["comment"]

                if proof_needed(q, entry["value"], "comment") and not entry.get("comment"):
                    missing.append({"question_id": qid, "mandatory": True, "what": "comment",
                                    "reason": "template requires a comment for this answer"})
                if proof_needed(q, entry["value"], "photo"):
                    photo = find_photo(q, evidence, run)
                    if photo:
                        entry["photo_ids"] = [photo["evidence_id"]]
                    else:
                        missing.append({"question_id": qid, "mandatory": True, "what": "photo",
                                        "reason": "template requires a photo for this answer"})
                if entry["value"] in q.get("action_on", []):
                    actions.append({"question_id": qid, "title": f"Corrective action: {q['text']}",
                                    "priority": q.get("action_priority", "medium"), "status": "proposed"})

        answers.append(entry)
        by_id[qid] = entry

    blocking = [m for m in missing if m["mandatory"]]
    return {
        "run_id": run["run_id"],
        "template_id": template["template_id"],
        "template_version": template["version"],
        "site_id": run["site_id"],
        "slot_start": run["slot_start"],
        "slot_end": run["slot_end"],
        "filled_by": {"kind": "agent", "id": AGENT, "on_behalf_of": run["executor"]["user_id"]},
        "answers": answers,
        "mandatory_questions": mandatory,
        "missing": missing,
        "proposed_actions": actions,
        "score": compute_score(template, by_id),
        "ready_for_verification": not blocking,
        "status": "ready_for_verification" if not blocking else "needs_information",
    }
