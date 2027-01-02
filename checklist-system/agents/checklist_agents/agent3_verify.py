"""Agent 3 - Second, independent verification.

Agent 3 never reads Agent 2's report. It rebuilds what the checklist should
say from the published template and the raw evidence, and compares that
with the filled checklist. It then applies the business rules that sit
above single answers.

The evidence logic below is written separately from rules.py on purpose:
a mistake in one evaluator must not be repeated by the other.
"""
from __future__ import annotations

import math
from datetime import datetime, timedelta

AGENT = "agent3_second_verification"


def _ts(text):
    return datetime.fromisoformat(text)


def _disc(qid, category, message, severity="blocking", expected=None, found=None):
    d = {"question_id": qid, "category": category, "severity": severity, "message": message}
    if expected is not None:
        d["expected"] = expected
    if found is not None:
        d["found"] = found
    return d


def _distance_m(lat1, lon1, lat2, lon2):
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


class _Evidence:
    """Index of the evidence that is acceptable for this run: right site, right time."""

    def __init__(self, bundle):
        self.run = bundle["run"]
        self.all = {e["evidence_id"]: e for e in bundle["evidence"]}
        self.lo = _ts(self.run["slot_start"])
        self.hi = _ts(self.run["slot_end"])

    def acceptable(self, item, extra_min=0):
        if item.get("site_id") != self.run["site_id"]:
            return False
        return self.lo - timedelta(minutes=extra_min) <= _ts(item["captured_at"]) <= self.hi

    def newest(self, kind, key_name, key_value, extra_min=0):
        hits = [e for e in self.all.values()
                if e["type"] == kind and e.get(key_name) == key_value and self.acceptable(e, extra_min)]
        hits.sort(key=lambda e: _ts(e["captured_at"]))
        return hits[-1] if hits else None


def _expected(q, ev):
    """Expected answer from raw evidence, or None when the evidence cannot answer."""
    rule = q.get("evidence_rule")
    if not rule:
        return None
    kind = rule["kind"]
    extra = rule.get("max_age_min", 0)
    if kind == "run_field":
        node = ev.run
        for part in rule["field"].split("."):
            node = node.get(part) if isinstance(node, dict) else None
        return None if node in (None, "") else {"value": node, "item": None}
    if kind == "reading":
        item = ev.newest("reading", "metric", rule["metric"], extra)
        return None if item is None else {"value": item["value"], "item": item}
    if kind == "threshold":
        item = ev.newest("reading", "metric", rule["metric"], extra)
        if item is None:
            return None
        x, limit, op = item["value"], rule["value"], rule["op"]
        holds = ((op == "<=" and x <= limit) or (op == "<" and x < limit) or (op == ">=" and x >= limit)
                 or (op == ">" and x > limit) or (op == "==" and x == limit))
        return {"value": rule.get("answer_true", "yes") if holds else rule.get("answer_false", "no"), "item": item}
    if kind == "observation":
        item = ev.newest("observation", "tag", rule["tag"], extra)
        return None if item is None else {"value": item["value"], "item": item}
    if kind == "record":
        item = ev.newest("record", "source", rule["source"], extra)
        if item is None or rule["field"] not in item.get("fields", {}):
            return None
        raw = item["fields"][rule["field"]]
        return {"value": ("yes" if raw else "no") if isinstance(raw, bool) else raw, "item": item}
    if kind == "photo":
        item = ev.newest("photo", "tag", rule["tag"], extra)
        return None if item is None else {"value": item["evidence_id"], "item": item}
    return None


def _shown(q, answers):
    cond = q.get("show_if")
    if not cond:
        return True
    parent = answers.get(cond["question_id"])
    return bool(parent) and parent.get("status") == "answered" and parent.get("value") in cond["in"]


def _needs(q, value, kind):
    proof = q.get("proof", {})
    if proof.get(kind, "optional") != "required":
        return False
    when = proof.get(kind + "_when")
    return value in when if when else True


def verify(template, filled, bundle, context=None):
    """template must be the currently published version from the template registry."""
    context = context or {}
    run = bundle["run"]
    ev = _Evidence(bundle)
    answers = {a["question_id"]: a for a in filled.get("answers", [])}
    questions = [(s, q) for s in template["sections"] for q in s["questions"]]
    out = []
    checkpoints = []

    # --- the checklist must be the published template, whole and unchanged
    if filled.get("template_id") != template["template_id"]:
        out.append(_disc(None, "template_version", "checklist was filled on a different template",
                         expected=template["template_id"], found=filled.get("template_id")))
    if filled.get("template_version") != template["version"]:
        out.append(_disc(None, "template_version", "checklist was filled on a template version that is not the published one",
                         expected=template["version"], found=filled.get("template_version")))
    known = {q["question_id"] for _, q in questions}
    for extra_q in sorted(set(answers) - known):
        out.append(_disc(extra_q, "structure", "answer belongs to no question of the published template"))
    if filled.get("site_id") != run["site_id"]:
        out.append(_disc(None, "structure", "checklist site differs from the run site",
                         expected=run["site_id"], found=filled.get("site_id")))

    slots = context.get("schedule_slots")
    if slots is not None and run["slot_start"] not in slots:
        out.append(_disc(None, "schedule", "run slot is not a slot of the schedule", found=run["slot_start"]))

    slot_label = _ts(run["slot_start"]).strftime("%H:%M")
    earned = 0
    possible = 0
    identity = {}
    identity_question = {}

    for _, q in questions:
        qid = q["question_id"]
        before = len(out)
        ans = answers.get(qid)
        if ans is None:
            out.append(_disc(qid, "structure", "question of the published template is missing from the checklist"))
            checkpoints.append({"question_id": qid, "final_status": "not_verified"})
            continue
        status, value = ans.get("status"), ans.get("value")
        shown = _shown(q, answers)
        applies = (not q.get("applicable_slots")) or slot_label in q["applicable_slots"]
        has_na = any(c["value"] == "na" for c in q.get("choices", []))

        if not shown:
            if status == "answered":
                out.append(_disc(qid, "visibility", "answered although the question should not be shown"))
            checkpoints.append({"question_id": qid, "final_status": "not_applicable" if status != "answered" else "not_verified"})
            continue
        if not applies:
            if has_na and not (status == "answered" and value == "na"):
                out.append(_disc(qid, "na_misuse", "must be N/A in this slot", expected="na", found=value))
            checkpoints.append({"question_id": qid, "final_status": "not_applicable" if len(out) == before else "not_verified"})
            continue
        if q.get("applicable_slots") and status == "answered" and value == "na":
            out.append(_disc(qid, "na_misuse", "N/A is not allowed in a slot where the question applies", found="na"))
            checkpoints.append({"question_id": qid, "final_status": "not_verified"})
            continue
        if status == "hidden":
            out.append(_disc(qid, "visibility", "marked hidden although the question should be shown"))
            checkpoints.append({"question_id": qid, "final_status": "not_verified"})
            continue

        want = _expected(q, ev)
        if status != "answered":
            sev = "blocking" if q.get("mandatory") else "warning"
            out.append(_disc(qid, "missing_answer", "not answered", sev))
        elif want is None:
            out.append(_disc(qid, "unsupported_answer", "no acceptable evidence exists for this answer", found=value))
        elif want["value"] != value:
            out.append(_disc(qid, "unsupported_answer", "evidence gives a different answer",
                             expected=want["value"], found=value))

        if status == "answered":
            allowed = [c["value"] for c in q.get("choices", [])]
            if allowed and value not in allowed:
                out.append(_disc(qid, "invalid_value", "not a choice of the template", found=value))
            for eid in ans.get("evidence_ids", []):
                item = ev.all.get(eid)
                if item is None:
                    out.append(_disc(qid, "evidence_invalid", f"cited evidence {eid} does not exist"))
                elif not ev.acceptable(item, q.get("evidence_rule", {}).get("max_age_min", 0)):
                    out.append(_disc(qid, "evidence_invalid", f"cited evidence {eid} is from another site or time"))
            if _needs(q, value, "comment") and not str(ans.get("comment") or "").strip():
                out.append(_disc(qid, "proof_missing", "required comment is absent"))
            if _needs(q, value, "photo"):
                tag = q.get("proof", {}).get("photo_tag", qid)
                ok = [p for p in ans.get("photo_ids", [])
                      if p in ev.all and ev.all[p]["type"] == "photo" and ev.all[p].get("tag") == tag
                      and ev.acceptable(ev.all[p])]
                if not ok:
                    out.append(_disc(qid, "proof_missing", "required photo is absent or not acceptable"))
            if value in q.get("action_on", []):
                if not any(a.get("question_id") == qid for a in filled.get("proposed_actions", [])):
                    out.append(_disc(qid, "action_missing", "this answer must raise a corrective action; none is listed"))

            # observations must come from a person assigned to the site
            site_users = context.get("site_users", {}).get(run["site_id"])
            if want and want["item"] and want["item"]["type"] == "observation" and site_users is not None:
                who = want["item"].get("captured_by")
                if who not in site_users:
                    out.append(_disc(qid, "evidence_invalid", f"observation was recorded by {who}, who is not assigned to this site"))

            if q.get("identity_role"):
                identity[q["identity_role"]] = str(value).strip().lower()
                identity_question[q["identity_role"]] = qid

        clean = len(out) == before and status == "answered"
        checkpoints.append({"question_id": qid, "final_status": "verified" if clean else "not_verified"})

    # --- business rules above single answers
    # score: plain arithmetic on the answers as they are written (wrong answers are reported separately)
    for _, q in questions:
        ans = answers.get(q["question_id"]) or {}
        points = {c["value"]: c.get("score") for c in q.get("choices", [])}
        best = [v for v in points.values() if v is not None]
        if best and ans.get("status") == "answered" and points.get(ans.get("value")) is not None:
            earned += points[ans["value"]]
            possible += max(best)
    claimed = filled.get("score") or {}
    percent = round(100 * earned / possible, 2) if possible else None
    if (claimed.get("earned"), claimed.get("possible"), claimed.get("percent")) != (earned, possible, percent):
        out.append(_disc(None, "score", "score on the checklist does not match the answers",
                         expected={"earned": earned, "possible": possible, "percent": percent}, found=claimed))

    if template.get("verification", {}).get("separation_of_duties"):
        if identity.get("filler") and identity.get("filler") == identity.get("reviewer"):
            out.append(_disc(identity_question.get("reviewer"), "segregation",
                             "the same person is named as filler and as reviewer", found=identity.get("filler")))
        verifier_ids = set(context.get("verifier_user_ids", []))
        if run["executor"]["user_id"] in verifier_ids:
            out.append(_disc(None, "segregation", "the executor is also listed as a verifier of this run",
                             found=run["executor"]["user_id"]))

    photo_use = {}  # photo id -> question that uses it
    for a in answers.values():
        for pid in list(a.get("photo_ids", [])) + list(a.get("evidence_ids", [])):
            if pid in ev.all and ev.all[pid]["type"] == "photo":
                photo_use.setdefault(pid, a["question_id"])
    old_hashes = set(context.get("known_photo_hashes", []))
    seen = {}
    for pid in sorted(photo_use):
        item, owner = ev.all[pid], photo_use[pid]
        digest = item.get("sha256")
        if digest and digest in old_hashes:
            out.append(_disc(owner, "duplicate_evidence", f"photo {pid} was already used in an earlier checklist", found=digest))
        if digest and digest in seen and seen[digest] != owner:
            out.append(_disc(owner, "duplicate_evidence", f"photo {pid} is the same file as the photo of {seen[digest]}", found=digest))
        if digest:
            seen.setdefault(digest, owner)
        fence = context.get("sites", {}).get(run["site_id"])
        if fence and item.get("geo"):
            far = _distance_m(item["geo"]["lat"], item["geo"]["lon"], fence["lat"], fence["lon"])
            if far > fence["radius_m"]:
                out.append(_disc(owner, "evidence_invalid", f"photo {pid} was taken {int(far)} m from the site", found=int(far)))

    blocking = [d for d in out if d["severity"] == "blocking"]
    named = {d["question_id"] for d in blocking if d["question_id"]}
    checkpoints = [dict(c, final_status="not_verified") if c["question_id"] in named else c for c in checkpoints]
    return {
        "agent": AGENT,
        "run_id": filled.get("run_id"),
        "discrepancies": out,
        "checkpoints": checkpoints,
        "recomputed_score": {"earned": earned, "possible": possible, "percent": percent},
        "result": "rejected" if blocking else "verified",
    }


def reconcile(first, second):
    """Join the two reports after both are finished. Agent 3's own result is already fixed by then."""
    key = lambda d: (d["question_id"], d["category"])
    first_keys = {key(d) for d in first["discrepancies"]}
    second_keys = {key(d) for d in second["discrepancies"]}
    missed = [d for d in second["discrepancies"] if key(d) not in first_keys]
    only_first = [d for d in first["discrepancies"] if key(d) not in second_keys]
    blocking = [d for d in first["discrepancies"] + second["discrepancies"] if d["severity"] == "blocking"]
    flagged = {d["question_id"] for d in blocking if d["question_id"]}
    checkpoints = [dict(c, final_status="not_verified") if c["question_id"] in flagged else c
                   for c in second["checkpoints"]]
    return {
        "run_id": second.get("run_id"),
        "final_result": "returned_for_correction" if blocking else "verified",
        "first_verification_result": first["result"],
        "second_verification_result": second["result"],
        "missed_by_first_verification": missed,
        "raised_only_by_first_verification": only_first,
        "checkpoints": checkpoints,
        "verified_checkpoints": sum(1 for c in checkpoints if c["final_status"] == "verified"),
        "not_verified_checkpoints": sum(1 for c in checkpoints if c["final_status"] == "not_verified"),
    }
