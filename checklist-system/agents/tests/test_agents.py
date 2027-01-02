"""Tests for Agents 1, 2 and 3 on synthetic scenarios.

Run from the checklist-system/agents folder:
    python -m unittest discover -s tests -v
"""
from __future__ import annotations

import copy
import inspect
import unittest
from pathlib import Path

from checklist_agents import agent1_execute, agent2_verify, agent3_verify, pipeline
from checklist_agents.common import choice_values, iter_questions, load_json, question_map
from checklist_agents.rules import valid_evidence

ROOT = Path(__file__).resolve().parents[2]
TEMPLATE_PATH = ROOT / "samples" / "templates" / "shift_round_sample.v2.json"
SCENARIOS = ROOT / "samples" / "scenarios"
TEMPLATE = load_json(TEMPLATE_PATH)
NAMES = sorted(p.name for p in SCENARIOS.iterdir() if p.is_dir())


def keys(report, blocking_only=True):
    return sorted(((d["question_id"] or ""), d["category"]) for d in report["discrepancies"]
                  if d["severity"] == "blocking" or not blocking_only)


def want(pairs):
    return sorted(((q or ""), c) for q, c in pairs)


def load(name):
    folder = SCENARIOS / name
    return (load_json(folder / "bundle.json"), load_json(folder / "context.json"), load_json(folder / "expected.json"))


class ScenarioResults(unittest.TestCase):
    """Each scenario must give exactly the result written by hand in expected.json."""

    def test_all_scenarios_match_expected(self):
        self.assertEqual(len(NAMES), 7)
        for name in NAMES:
            with self.subTest(scenario=name):
                _, _, exp = load(name)
                r = pipeline.run_scenario(SCENARIOS / name, TEMPLATE_PATH)
                self.assertEqual(r["final"]["final_result"], exp["final_result"])
                if r["filled_by"] == "agent1":
                    f = r["filled"]
                    self.assertEqual(f["status"], exp["agent1_status"])
                    self.assertEqual([[m["question_id"], m["what"]] for m in f["missing"]], exp["agent1_missing"])
                    if "agent1_score" in exp:
                        self.assertEqual(f["score"], exp["agent1_score"])
                    if "agent1_actions" in exp:
                        self.assertEqual([a["question_id"] for a in f["proposed_actions"]], exp["agent1_actions"])
                if "agent2_result" in exp:
                    self.assertEqual(r["first"]["result"], exp["agent2_result"])
                    self.assertEqual(keys(r["first"]), want(exp["agent2_found"]))
                    self.assertEqual(r["second"]["result"], exp["agent3_result"])
                    self.assertEqual(keys(r["second"]), want(exp["agent3_found"]))
                    missed = sorted(((d["question_id"] or ""), d["category"])
                                    for d in r["final"]["missed_by_first_verification"])
                    self.assertEqual(missed, want(exp["missed_by_first"]))
                    self.assertEqual(r["final"]["verified_checkpoints"], exp["verified_checkpoints"])
                    self.assertEqual(r["final"]["not_verified_checkpoints"], exp["not_verified_checkpoints"])


class Agent1NeverInvents(unittest.TestCase):
    def test_every_answer_cites_valid_evidence(self):
        qmap = question_map(TEMPLATE)
        for name in NAMES:
            bundle, _, _ = load(name)
            filled = agent1_execute.execute(TEMPLATE, bundle)
            valid_ids = {e["evidence_id"] for e in valid_evidence(bundle["evidence"], bundle["run"])}
            for ans in filled["answers"]:
                with self.subTest(scenario=name, question=ans["question_id"]):
                    if ans["status"] != "answered":
                        self.assertNotIn("value", ans)
                        continue
                    rule_kind = qmap[ans["question_id"]]["evidence_rule"]["kind"]
                    if ans["value"] == "na" or rule_kind == "run_field":
                        continue
                    self.assertTrue(ans["evidence_ids"], "an answer must cite evidence")
                    self.assertLessEqual(set(ans["evidence_ids"]), valid_ids)
                    self.assertLessEqual(set(ans.get("photo_ids", [])), valid_ids)

    def test_unanswered_questions_stay_empty(self):
        for name in ("missing_evidence", "wrong_site_and_stale"):
            bundle, _, exp = load(name)
            filled = agent1_execute.execute(TEMPLATE, bundle)
            by_id = {a["question_id"]: a for a in filled["answers"]}
            self.assertFalse(filled["ready_for_verification"])
            for qid in exp["agent1_unanswered"]:
                self.assertEqual(by_id[qid]["status"], "missing_evidence")
                self.assertNotIn("value", by_id[qid])
            cited = {e for a in filled["answers"] for e in a.get("evidence_ids", []) + a.get("photo_ids", [])}
            self.assertFalse(cited & set(exp.get("agent1_never_cites", [])))

    def test_removing_any_evidence_never_leaves_a_ready_checklist(self):
        bundle, _, _ = load("deviation_midday")
        for item in bundle["evidence"]:
            with self.subTest(removed=item["evidence_id"]):
                smaller = {"run": bundle["run"], "evidence": [e for e in bundle["evidence"] if e is not item]}
                filled = agent1_execute.execute(TEMPLATE, smaller)
                self.assertFalse(filled["ready_for_verification"])
                cited = {e for a in filled["answers"] for e in a.get("evidence_ids", []) + a.get("photo_ids", [])}
                self.assertNotIn(item["evidence_id"], cited)

    def test_mandatory_questions_are_listed(self):
        bundle, _, _ = load("clean_midday")
        filled = agent1_execute.execute(TEMPLATE, bundle)
        self.assertEqual(filled["mandatory_questions"], [q["question_id"] for _, q in iter_questions(TEMPLATE) if q.get("mandatory")])


class VerifiersCatchChangedAnswers(unittest.TestCase):
    def test_any_flipped_answer_is_caught_by_both(self):
        bundle, context, _ = load("clean_opening")
        good = agent1_execute.execute(TEMPLATE, bundle)
        qmap = question_map(TEMPLATE)
        flips = 0
        for i, ans in enumerate(good["answers"]):
            choices = choice_values(qmap[ans["question_id"]])
            if ans["status"] != "answered" or not choices:
                continue
            for other in choices:
                if other == ans["value"]:
                    continue
                flips += 1
                bad = copy.deepcopy(good)
                bad["answers"][i]["value"] = other
                with self.subTest(question=ans["question_id"], changed_to=other):
                    first = agent2_verify.verify(TEMPLATE, bad, bundle)
                    second = agent3_verify.verify(TEMPLATE, bad, bundle, context)
                    self.assertEqual(first["result"], "returned_for_correction")
                    self.assertEqual(second["result"], "rejected")
                    self.assertIn(ans["question_id"], {d["question_id"] for d in first["discrepancies"]})
                    self.assertIn(ans["question_id"], {d["question_id"] for d in second["discrepancies"]})
        self.assertEqual(flips, 7)

    def test_incomplete_checklist_is_refused_by_both(self):
        for name in ("missing_evidence", "wrong_site_and_stale"):
            _, _, exp = load(name)
            r = pipeline.run_scenario(SCENARIOS / name, TEMPLATE_PATH, force_verify=True)
            self.assertEqual(r["first"]["result"], exp["forced_agent2_result"])
            self.assertEqual(r["second"]["result"], exp["forced_agent3_result"])
            self.assertEqual(r["final"]["final_result"], "returned_for_correction")

    def test_no_checkpoint_is_verified_without_evidence(self):
        for name in NAMES:
            r = pipeline.run_scenario(SCENARIOS / name, TEMPLATE_PATH, force_verify=True)
            answers = {a["question_id"]: a for a in r["filled"]["answers"]}
            flagged = {d["question_id"] for d in r["first"]["discrepancies"] + r["second"]["discrepancies"]}
            for c in r["final"]["checkpoints"]:
                if c["final_status"] == "verified":
                    with self.subTest(scenario=name, question=c["question_id"]):
                        self.assertEqual(answers[c["question_id"]]["status"], "answered")
                        self.assertNotIn(c["question_id"], flagged)


class Agent3IsIndependent(unittest.TestCase):
    def test_agent3_does_not_use_agent2_or_the_shared_rules(self):
        source = inspect.getsource(agent3_verify)
        imports = [line for line in source.splitlines() if line.startswith(("import ", "from "))]
        self.assertEqual(imports, ["from __future__ import annotations", "import math",
                                   "from datetime import datetime, timedelta"])

    def test_agent3_verify_takes_no_first_report(self):
        self.assertEqual(list(inspect.signature(agent3_verify.verify).parameters),
                         ["template", "filled", "bundle", "context"])


if __name__ == "__main__":
    unittest.main()
