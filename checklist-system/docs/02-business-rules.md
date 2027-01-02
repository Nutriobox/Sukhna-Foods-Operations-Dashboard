# Business rules and operational requirements (draft 1)

Mark: **[brief]** = stated in the project brief; **[seen]** = how Sukhna uses Pulse today; **[proposed]** = my proposal, to be confirmed by Rahul and the operations team. Nothing marked [proposed] is decided.

## A. Rules the three agents follow (built and tested)
1. An answer needs evidence from the same site, captured inside the checklist's time window. No evidence, no answer. [brief: never invent results]
2. Agent 1 fills and lists what is missing. It never submits as verified and never approves. [brief]
3. A checklist with a mandatory answer, photo or comment missing is not sent for verification; it goes back with the list. [brief]
4. Agent 2 checks every answer against its evidence and returns discrepancies. It does not correct. [brief]
5. Agent 3 verifies from the template and raw evidence and does not read Agent 2's report. [brief: independent]
6. A checkpoint is "verified" only when it is answered, its evidence is acceptable and no blocking finding names it. [brief]
7. "Verified" means the record is true and complete. A truthful "No" with its proof and corrective action is a verified record.
8. The final result is "verified" only when both verifications have no blocking finding; otherwise "returned for correction".

## B. Rules for the system [proposed]
| # | Rule | Why |
|---|---|---|
| B1 | A checklist is always filled on the published version of its template; the version is stored with it | Pulse overwrites edits with no history [help] |
| B2 | A published version cannot be edited; a change makes a new version | Old reports stay readable against their own questions |
| B3 | After submit, answers change only when the checklist is returned; every change is logged | Same reason |
| B4 | The filler cannot verify their own checklist; first and second verifier are different | In Pulse the same name was typed as filler and reviewer [seen] |
| B5 | Photos from the camera by default; gallery only where a schedule allows it | Pulse has this setting; one schedule allows gallery [seen] |
| B6 | A photo carries time, place and a fingerprint; a photo used before is flagged | Reused photos cannot be seen in Pulse today |
| B7 | A scheduled checklist has a start, an end and a cutoff; after the cutoff it is "missed" | Pulse cutoff on one schedule is 394 days [seen], which makes "late" meaningless |
| B8 | One checklist per site per slot; the first assignee who starts it owns it | Pulse "one user per site" + "lock until completion" [seen] |
| B9 | An answer listed for action opens an Action with owner and due date; an Action is closed with proof and checked by someone else | 48 Actions open, 0 closed in Pulse [seen] |
| B10 | The phone works offline and syncs later; the server's clock decides late / on time | Factory network drops; one factory screen was found on the wrong time zone |
| B11 | Access by role and by site; a user sees only their sites | Pulse: 450 users, 4 permission sets [seen] |
| B12 | Every action by an agent is logged as the agent, never as a person | Accountability |

## C. Operational requirements that need answers (see `04-open-questions.md`)
Cut-off times per checklist, who the two verifiers are at each site, which answers must open an Action, the real limits (temperatures and so on), which checklists come first, photo retention time, languages, and which devices are used.

## D. What is deliberately not decided by me
Company responsibilities (who fills, who verifies, who closes actions), real limits, and whether an agent's verification alone is enough or a person must confirm it.
