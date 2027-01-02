# Checklist system (Pulse Pro replacement) - Days 1 to 6 work

Our own checklist system for Web and Android. Pulse Pro is the reference only.
State on 2 January 2027: discovery, three agents with tests, and the architecture draft. No server, no app yet.

| Folder | What |
|---|---|
| `docs/` | `01-discovery-addendum.md`, `02-business-rules.md`, `03-architecture.md`, `04-open-questions.md`, `TRACKER.md` |
| `agents/checklist_agents/` | Agent 1 (`agent1_execute.py`), Agent 2 (`agent2_verify.py`), Agent 3 (`agent3_verify.py`), `pipeline.py`, `cli.py` |
| `agents/prompts/` | role instructions for running the three roles as Claude agents |
| `agents/tests/` | tests (Python standard library only) |
| `samples/` | one synthetic template and seven synthetic scenarios; `build_samples.py` rebuilds them |
| `db/` | `schema.sql` (PostgreSQL) and `test_schema.mjs` |
| `reference/pulse/` | the vendor's sample Excel upload file, for reference only |

## Run the agent tests
```
cd agents
python -m unittest discover -s tests -v
python -m checklist_agents.cli                 # result table for all scenarios
python -m checklist_agents.cli seeded_rule_errors   # full JSON for one
```

## Test the database structure
Needs Node and the `@electric-sql/pglite` package in the folder you run from:
```
node db/test_schema.mjs db/schema.sql
```

All data under `samples/` is invented. The limits in the sample template are test values, not company standards.
