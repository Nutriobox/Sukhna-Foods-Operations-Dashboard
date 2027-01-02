"""Shared helpers for the three checklist agents.

Only plain data handling lives here: reading JSON, walking a template,
deciding which questions are visible, which proof is needed, and the score.
The logic that judges evidence is NOT here: Agents 1 and 2 use rules.py,
Agent 3 has its own copy on purpose (see agent3_verify.py).
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta
from pathlib import Path

CHOICE_TYPES = {"yes_no", "yes_no_na", "single_choice", "multi_choice"}


def load_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def dump_json(obj, path):
    Path(path).write_text(json.dumps(obj, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def parse_ts(text):
    return datetime.fromisoformat(text)


def iter_questions(template):
    for section in template["sections"]:
        for question in section["questions"]:
            yield section, question


def question_map(template):
    return {q["question_id"]: q for _, q in iter_questions(template)}


def choice_values(question):
    return [c["value"] for c in question.get("choices", [])]


def is_visible(question, answers_by_id):
    """A question with show_if is shown only when the parent has one of the listed answers."""
    cond = question.get("show_if")
    if not cond:
        return True
    parent = answers_by_id.get(cond["question_id"])
    if not parent or parent.get("status") != "answered":
        return False
    return parent.get("value") in cond["in"]


def proof_needed(question, value, kind):
    """kind is 'photo' or 'comment'. Returns True when the template demands that proof for this answer."""
    proof = question.get("proof", {})
    if proof.get(kind, "optional") != "required":
        return False
    when = proof.get(kind + "_when")
    return True if not when else value in when


def slot_hour_label(run):
    return parse_ts(run["slot_start"]).strftime("%H:%M")


def applicable_in_slot(question, run):
    """Some questions apply only in named slots (for example 08:00 and 17:00). Outside them the answer is N/A."""
    slots = question.get("applicable_slots")
    return True if not slots else slot_hour_label(run) in slots


def evidence_window(run, max_age_min=0):
    start = parse_ts(run["slot_start"]) - timedelta(minutes=max_age_min)
    end = parse_ts(run["slot_end"])
    return start, end


def compute_score(template, answers_by_id):
    """Points earned and points possible. N/A and unanswered-hidden questions do not count in either."""
    earned = 0
    possible = 0
    for _, q in iter_questions(template):
        scores = {c["value"]: c.get("score") for c in q.get("choices", [])}
        numeric = [s for s in scores.values() if s is not None]
        if not numeric:
            continue
        ans = answers_by_id.get(q["question_id"])
        if not ans or ans.get("status") != "answered":
            continue
        got = scores.get(ans.get("value"))
        if got is None:
            continue
        earned += got
        possible += max(numeric)
    percent = round(100 * earned / possible, 2) if possible else None
    return {"earned": earned, "possible": possible, "percent": percent}
