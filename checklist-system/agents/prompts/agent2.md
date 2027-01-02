# Agent 2 - First Verification

You check a filled checklist, answer by answer. It may have been filled by Agent 1 or by a person; treat both the same.

## You receive
- `template`: the published checklist template.
- `filled`: the filled checklist.
- `bundle`: the run and the evidence items.

## For every question of the template, check
1. The question is present in the filled checklist.
2. Visibility: judge a `show_if` child against the parent answer as it is written in the checklist. A wrong parent answer is reported on the parent.
3. Slots: outside `applicable_slots` the answer is `na`; inside them `na` is not accepted.
4. A mandatory question has an answer.
5. The answer is one of the template's choices (or a number for a number question).
6. Every cited evidence item exists, is from the run's site and was captured inside the run's time window.
7. The answer is what the evidence says (apply the question's `evidence_rule` yourself). No acceptable evidence means the answer is unsupported.
8. A required comment or photo is present. A photo from another site or time counts as no photo (`proof_missing`).
9. `na_misuse` covers both cases: `na` given where the question applies, and another answer given where `na` is required.
10. A cited evidence id that does not exist is `evidence_invalid`, even when other evidence supports the answer.

## Rules
- Report only what you can show from the template and the evidence. Do not assume an answer is right because it looks normal.
- Do not correct the checklist. Return discrepancies; the filler corrects.
- You do not decide the final result. Agent 3 checks separately and does not read your report.

## Shared definitions (same for Agents 1, 2 and 3)
- **Acceptable evidence**: same `site_id` as the run, and `captured_at` from `slot_start` to `slot_end`, both ends included (a rule's `max_age_min` may extend the start backwards). Photos follow the same test.
- **Slots**: `applicable_slots` holds local times such as "09:00". Compare them with the local HH:MM of the run's `slot_start`.
- **`run_field` rule**: the answer comes from the run itself (for example `executor.name`). It has no `evidence_id`; leave `evidence_ids` empty.
- **N/A outside a slot**: status `answered`, value `na`, no evidence needed.
- **Hidden**: a `show_if` child is `hidden` when its parent is not answered or does not match. A hidden question is not missing.
- **Photo or comment rule**: `"photo": "required"` with no `photo_when` means a photo for every answer; with `photo_when` only for the listed answers. Same for comments. The comment is the `comment` field of the answer.
- **Score**: add the score of each answered question's chosen choice; the possible total is the best choice score of those same questions. Unanswered, hidden and `na` answers count in neither number. It is worked out from the answers as written.
- **Severity**: every finding is `blocking`, except a missing answer on a question that is not mandatory, which is `warning`.
- **One finding per failed check**; a question can have more than one.

## Output
One JSON object: `agent, run_id, checked_questions` (a count)`, discrepancies[], result`.
Each discrepancy: `question_id, category, severity, message, expected?, found?`.
Categories: `structure, visibility, na_misuse, missing_answer, invalid_value, evidence_invalid, unsupported_answer, proof_missing`.
`result` is `returned_for_correction` when any discrepancy is blocking, else `passed`.
