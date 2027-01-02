"""Runs one checklist through the three agents.

Order: Agent 1 fills (skipped when a person already filled it) -> Agent 2 and
Agent 3 verify separately -> reconcile joins their reports.

A checklist that Agent 1 could not complete is NOT sent for verification.
It goes back with the list of missing information. `force_verify` exists only
so tests can prove that Agents 2 and 3 also refuse an incomplete checklist.
"""
from __future__ import annotations

from pathlib import Path

from . import agent1_execute, agent2_verify, agent3_verify
from .common import load_json


def run(template, bundle, filled=None, context=None, force_verify=False):
    source = "person"
    if filled is None:
        filled = agent1_execute.execute(template, bundle)
        source = "agent1"
    result = {"filled_by": source, "filled": filled, "first": None, "second": None, "final": None}

    if source == "agent1" and not filled["ready_for_verification"] and not force_verify:
        result["final"] = {"run_id": filled["run_id"], "final_result": "needs_information",
                           "missing": filled["missing"]}
        return result

    first = agent2_verify.verify(template, filled, bundle)
    second = agent3_verify.verify(template, filled, bundle, context)  # Agent 3 is not given `first`
    result.update(first=first, second=second, final=agent3_verify.reconcile(first, second))
    return result


def run_scenario(scenario_dir, template_path, force_verify=False):
    scenario_dir = Path(scenario_dir)
    template = load_json(template_path)
    bundle = load_json(scenario_dir / "bundle.json")
    filled_path = scenario_dir / "filled.json"
    context_path = scenario_dir / "context.json"
    filled = load_json(filled_path) if filled_path.exists() else None
    context = load_json(context_path) if context_path.exists() else None
    return run(template, bundle, filled, context, force_verify)
