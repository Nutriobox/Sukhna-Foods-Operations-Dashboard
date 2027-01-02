# Architecture (Day 6, draft 1)

An original system for Web and Android. Pulse Pro is a reference for what the work needs, not a design to copy: our screens, names and data model are our own.

Mark: **Decided** = fixed by the brief or built and tested today. **Proposed** = my recommendation, needs approval. Nothing below was created on any server.

## 1. Parts of the system

```
 Android app (offline first)        Web app (admin + filling + review)
        |                                   |
        +----------- HTTPS API -------------+
                         |
        +----------------+-----------------+
        |                |                 |
   PostgreSQL       Photo storage     Agent workers
  (db/schema.sql)  (object storage)   (Agents 1, 2, 3 as service users)
```

| Part | Proposal | State |
|---|---|---|
| Database | PostgreSQL | Structure written and tested (section 2) |
| API | One small TypeScript service; every rule is enforced on the server, never only in the app | Proposed |
| Web app | Next.js + TypeScript (the team already runs this stack for the dashboard) | Proposed |
| Android app | Native Kotlin, local SQLite (Room), background sync (WorkManager), camera capture | Proposed; alternative: React Native. Needs a decision |
| Photo storage | Object storage with private files and time-limited links | Proposed |
| Agents | Python workers calling the API with their own service users | Core logic built and tested |

## 2. Database structure
File `db/schema.sql`: 25 tables.

| Group | Tables |
|---|---|
| People and places | sites (tree: company, region, branch, site, area), users, roles, permissions, role_permissions, user_roles, groups, group_members |
| Templates | templates, template_versions, template_access |
| Schedules | schedules, schedule_sites, schedule_assignees |
| Filled checklists | runs, answers, evidence, answer_evidence |
| Verification | verifications, discrepancies, actions |
| Sync and audit | devices, sync_mutations, change_feed, audit_log |

Rules the database itself enforces (each one tested, see `db/test_schema.mjs`):
- a run starts only on a published template version;
- a published version cannot be edited or deleted, and a template has one published version at a time;
- an answer has a value only when its status is "answered", and one answer per question;
- answers cannot change after submit unless the run is returned;
- the executor cannot verify their own run; the two verification levels need two different verifiers;
- one run per schedule, site and slot;
- a photo needs a fingerprint and a stored file;
- the audit log can only grow.

Test: loaded into PostgreSQL 19.0 (PGlite, a local build of PostgreSQL that runs inside Node) and 23 checks passed. Not yet loaded on a real server.

## 3. User roles and permissions
Seven roles to start with (Pulse has 75 permissions in 14 groups; most are for modules we are not building).

| Permission | Admin | Template manager | Site manager | Executor | Verifier 1 | Verifier 2 | Viewer |
|---|---|---|---|---|---|---|---|
| Manage users, roles, sites | Yes | | | | | | |
| Create and edit draft templates | Yes | Yes | | | | | |
| Publish a template version | Yes | Yes | | | | | |
| Create and edit schedules | Yes | Yes | Own sites | | | | |
| Fill and submit a checklist | | | Own sites | Own sites | | | |
| First verification | | | | | Own sites | | |
| Second verification | | | | | | Own sites | |
| Assign and close actions | Yes | | Own sites | Close own | | | |
| Check a closed action | | | Own sites | | Own sites | Own sites | |
| See reports | All | All | Own sites | Own | Own sites | Own sites | Own sites |
| Export data | Yes | | Own sites | | | | |

A role is held everywhere or at one site and everything under it. Agents 1, 2 and 3 are users marked as agents, with the Executor, Verifier 1 and Verifier 2 roles. Which people hold which role is a question for operations.

## 4. Question and answer formats

A template version holds one JSON document. This is the format the agents already read (`samples/templates/shift_round_sample.v2.json`):

```json
{ "template_id": "...", "version": 2,
  "verification": { "levels": 2, "separation_of_duties": true },
  "sections": [ { "section_id": "s2", "title": "Cold room", "questions": [
    { "question_id": "q03_cold_temp_ok", "text": "...", "type": "yes_no", "mandatory": true,
      "choices": [ {"value": "yes", "label": "Yes", "score": 1}, {"value": "no", "label": "No", "score": 0} ],
      "proof": { "photo": "required", "photo_when": ["no"], "photo_tag": "cold_room_display" },
      "show_if": { "question_id": "...", "in": ["no"] },
      "applicable_slots": ["09:00", "21:00"],
      "action_on": ["no"], "action_priority": "high",
      "evidence_rule": { "kind": "threshold", "metric": "cold_room_temp_c", "op": "<=", "value": 5 } } ] } ] }
```

| Question type | Answer value |
|---|---|
| yes_no, yes_no_na, single_choice | the choice value, for example `"yes"` |
| multi_choice | list of choice values |
| text, long_text | string |
| number | number (template may give unit, min, max) |
| date, time, datetime | ISO text |
| photo, signature, file | evidence id |
| barcode | string |

An answer: `{question_id, status: answered | missing_evidence | hidden, value, comment, evidence_ids[], photo_ids[], basis}`.
An evidence item: `{evidence_id, type: photo | reading | observation | record, site_id, captured_at, captured_by, ...}` plus `sha256`, place and file for photos.
Question ids are text and never reused inside a template, so answers from different versions can be compared.

The Pulse Excel layout (8 columns, 13 type codes) can be read into this format for moving the existing checklists across. The importer is not written yet.

## 5. Template version management
1. A template has versions 1, 2, 3... A new version starts as a draft copy of the last one.
2. Publishing fixes the content, stores its checksum, and retires the earlier published version.
3. A run stores the version it was started on and is always shown and verified against that version.
4. A run already in progress when a new version is published finishes on its own version. (Not built yet: today Agent 3 reports every checklist whose version is not the published one, without looking at when it was started.)
5. Devices download the published version with its checksum and refuse to start on a stale one when online.

## 6. Web and Android synchronization
- The phone keeps its assigned templates, schedules and open runs in a local database and works without network.
- Every run, answer and evidence item gets its id on the device (uuid), so it is the same record after upload.
- Each change is sent as a mutation with its own id. Sending the same mutation twice changes nothing (`sync_mutations`).
- Each answer has a revision number. Before submit, the later change to one answer wins and the earlier one is kept in the audit log. After submit, the server copy wins; a late offline edit is refused and shown to the user.
- Photos upload separately from answers, with their fingerprint; a run is "submitted" on the server only when all its photos have arrived.
- The phone pulls changes with "everything after number N" from `change_feed`.
- The server's clock decides on time / late / missed. The phone sends its own clock with each change so a wrong phone clock is seen, not trusted.
- The web app works online only.

## 7. Test data and test accounts
- Only invented data: sites `TEST-SITE-01`, `TEST-SITE-02`; users Test Executor One, Test Supervisor One and the three agent users; emails on the reserved `.invalid` domain.
- `samples/build_samples.py` builds the seven test scenarios; the same script style will seed the staging database.
- No real Pulse report, photo or user list is copied into tests without approval.
- Test accounts exist only in staging. Passwords are set by the owner, never written in the repository or in chat.

## 8. AWS deployment responsibilities (proposed)
The AWS connector was disconnected today, so existing AWS resources were not listed. What is known from earlier work: the Lightsail Windows machines run the PACT robots; they are production machines and are not suitable for hosting this system.

| Task | Who |
|---|---|
| AWS account, billing, approving any new resource | Owner |
| Choosing region and sizes, writing the setup as code | Developer (Claude Code session), reviewed by the owner |
| Creating staging resources | Developer, only after written approval |
| Creating production resources, domain, certificates | Developer with the owner present |
| Secrets (database password, keys) | Owner enters them; never in the repository or chat |
| Backups and restore test | Developer sets up, owner confirms the restore test |
| User, site and template master data | Operations team |
| Watching alerts after go-live | To be named |

Open choice (needs approval, costs money either way): database and files on AWS (managed PostgreSQL + S3) or on a new, separate Supabase project. Nothing is created until this is approved.

## 9. GitHub repository structure (proposed)
A new private repository, separate from the operations dashboard, so a checklist change can never break WIP / FG / Secondary. Today's work sits in the `checklist-system/` folder of a dashboard worktree, not committed, and can be moved as it is.

```
checklist-system/
  docs/            discovery, business rules, architecture, questions, tracker
  db/              schema.sql, migrations/, test_schema.mjs
  agents/          checklist_agents/ (Agents 1, 2, 3), prompts/, tests/
  samples/         templates/, scenarios/ (synthetic)
  reference/       vendor sample file (reference only)
  api/             (Day 7+) server
  web/             (Day 7+) web app
  android/         (Day 7+) Android app
  infra/           (Day 7+) setup as code for staging and production
  .github/workflows/  tests on every pull request
```
Branches: `main` protected, work on short branches, pull request with tests passing before merge.

## 10. Isolated staging environment (proposed)
- Own database, own photo storage, own web address, own API keys. Nothing shared with production or with the operations dashboard.
- Android: a separate "staging" build with its own app id and a visible STAGING banner, so it can sit beside the real app.
- Only synthetic data (section 7).
- Deploys to staging happen from `main` automatically; production only by a manual, approved step.
- Pulse Pro stays read-only and is never connected to staging by a write path.
