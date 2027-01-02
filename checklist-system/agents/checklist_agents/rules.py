"""Evidence rules used by Agent 1 (to fill) and Agent 2 (to check a claim).

A question may carry an "evidence_rule". The rule says which piece of evidence
can answer the question. If no valid evidence is found, the result is
"missing_evidence": an answer is never made up.

Rule kinds
  threshold    a sensor / instrument reading compared with a limit -> yes / no
  reading      a reading copied as a number
  observation  a person's recorded observation (value + optional note)
  record       a field of a system record (roster, cash count, handover log)
  photo        a photo with a tag; the answer is the evidence id
  run_field    a field of the run itself (for example the executor's name)
"""
from __future__ import annotations

from .common import evidence_window, parse_ts

OPS = {
    "<=": lambda a, b: a <= b,
    "<": lambda a, b: a < b,
    ">=": lambda a, b: a >= b,
    ">": lambda a, b: a > b,
    "==": lambda a, b: a == b,
}


def valid_evidence(evidence, run, max_age_min=0):
    """Evidence counts only when it is from the same site and inside the time window of the run."""
    start, end = evidence_window(run, max_age_min)
    out = []
    for item in evidence:
        if item.get("site_id") != run["site_id"]:
            continue
        ts = parse_ts(item["captured_at"])
        if start <= ts <= end:
            out.append(item)
    return out


def _latest(items):
    return max(items, key=lambda i: parse_ts(i["captured_at"])) if items else None


def find_photo(question, evidence, run):
    tag = question.get("proof", {}).get("photo_tag", question["question_id"])
    photos = [e for e in valid_evidence(evidence, run) if e["type"] == "photo" and e.get("tag") == tag]
    return _latest(photos)


def derive(question, evidence, run):
    """Return what the evidence says for this question.

    Result keys: status ('answered' or 'missing_evidence'), value, evidence_ids, basis, comment, reason.
    """
    rule = question.get("evidence_rule")
    if not rule:
        return {"status": "missing_evidence", "reason": "no evidence rule on this question; a person must answer"}

    kind = rule["kind"]
    usable = valid_evidence(evidence, run, rule.get("max_age_min", 0))

    if kind == "run_field":
        value = run
        for key in rule["field"].split("."):
            value = value.get(key) if isinstance(value, dict) else None
        if value in (None, ""):
            return {"status": "missing_evidence", "reason": f"run field {rule['field']} is empty"}
        return {"status": "answered", "value": value, "evidence_ids": [], "basis": f"run field {rule['field']}"}

    if kind in ("threshold", "reading"):
        item = _latest([e for e in usable if e["type"] == "reading" and e.get("metric") == rule["metric"]])
        if not item:
            return {"status": "missing_evidence", "reason": f"no valid reading for {rule['metric']}"}
        if kind == "reading":
            return {"status": "answered", "value": item["value"], "evidence_ids": [item["evidence_id"]],
                    "basis": f"reading {rule['metric']}={item['value']}"}
        ok = OPS[rule["op"]](item["value"], rule["value"])
        value = rule.get("answer_true", "yes") if ok else rule.get("answer_false", "no")
        return {"status": "answered", "value": value, "evidence_ids": [item["evidence_id"]],
                "basis": f"reading {rule['metric']}={item['value']} {rule['op']} {rule['value']} is {ok}"}

    if kind == "observation":
        item = _latest([e for e in usable if e["type"] == "observation" and e.get("tag") == rule["tag"]])
        if not item:
            return {"status": "missing_evidence", "reason": f"no valid observation tagged {rule['tag']}"}
        return {"status": "answered", "value": item["value"], "evidence_ids": [item["evidence_id"]],
                "basis": f"observation {rule['tag']} by {item.get('captured_by')}", "comment": item.get("note")}

    if kind == "record":
        item = _latest([e for e in usable if e["type"] == "record" and e.get("source") == rule["source"]])
        if not item or rule["field"] not in item.get("fields", {}):
            return {"status": "missing_evidence", "reason": f"no valid record {rule['source']}.{rule['field']}"}
        raw = item["fields"][rule["field"]]
        value = ("yes" if raw else "no") if isinstance(raw, bool) else raw
        return {"status": "answered", "value": value, "evidence_ids": [item["evidence_id"]],
                "basis": f"record {rule['source']}.{rule['field']}={raw}", "comment": item.get("note")}

    if kind == "photo":
        item = _latest([e for e in usable if e["type"] == "photo" and e.get("tag") == rule["tag"]])
        if not item:
            return {"status": "missing_evidence", "reason": f"no valid photo tagged {rule['tag']}"}
        return {"status": "answered", "value": item["evidence_id"], "evidence_ids": [item["evidence_id"]],
                "basis": f"photo {rule['tag']}"}

    return {"status": "missing_evidence", "reason": f"unknown evidence rule kind {kind}"}
