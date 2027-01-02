# Discovery addendum (2 January 2027)

Adds to the first discovery report. Pulse Pro is the reference system only. Everything here was read, nothing was saved, started, uploaded or changed in Pulse.

Source marks: **[seen]** = read on the Pulse web app today; **[help]** = vendor help pages (not seen working); **[file]** = the vendor's sample file.

## 1. Official Excel upload format [file]

File: `reference/pulse/pulse_checklist_upload_format_without_action_config.xlsx` (12,575 bytes), the file behind the "Template Format" button in Upload Template.

Sheet **Template**: one row per question.

| Column | Meaning | Sample row |
|---|---|---|
| question_title | Question text | Equipments were in working conditions? |
| hint_text | Instruction under the question | Turn each and every equipment ON before answering... |
| question_type | Type code (list below) | yes_no_na |
| section_name | Section the question belongs to | Maintenance |
| question_choices_count | Number of options | 3 |
| choice_1::score, choice_2::score, choice_3::score | One column per option, written `Label::score` | Yes::4, No::6, Na::8 |

Sheet **Help**: column descriptions and the 13 type codes: `input` (short text), `textarea` (long text), `number`, `radio` (multiple choice), `yes_no_na`, `yes_no`, `checkbox`, `upload`, `date`, `time`, `signature`, `barcode`, `qrcode`.

What the file cannot carry: mandatory flag, photo / comment rules, action rules, show-if logic, sub-sections, section guidelines, the other 11 of the 24 builder question types. The Help sheet also names a `question_choices` column that the Template sheet does not have. So an uploaded checklist still needs its settings done by hand in the builder. (Upload itself was not tried: it would create a template.)

## 2. Scheduling [seen]

Schedule list: Recurring and Quick One-Time. One existing schedule was opened for reading and left with Cancel (ROUND OF 8 - SHIFT INCHARGE, id 14550). The form has six parts:

1. **Inspection Details**: template, schedule name.
2. **Evidence Collection**: Camera Only (recommended) or Allow Gallery Images. On this schedule gallery images are allowed and the form shows a warning about data integrity.
3. **Target Locations**: 11 sites.
4. **Assignees**: 12 users.
5. **Schedule & Timing**: frequency Hourly / Daily / Weekly / Monthly / Quarterly; run days Mon to Sun; start and end date (07-12-2026 to 07-12-2027); cutoff period in days; time window 09:00 to 22:00, every 4 hours, offset 1 hour 0 min. The selected run days could not be read from the screen. The cutoff field shows 394 days while its own help text says 1 to 29 days and "max 364": the form's texts do not agree with each other.
6. **Advanced Behaviour**: Allow reassignment (off), Assignment rule "One user per site" (first assigned user who starts completes it), Incomplete handling "Lock until completion" (only the original assignee can resume).

Not opened: the New Schedule and Quick One-Time forms (their buttons may create a draft).

## 3. Filling [seen + help]

Start Inspection page [seen]: three tabs and a language switch.
- **Anytime**: every checklist this login may start (82 listed).
- **Scheduled**: a week strip with the day's scheduled checklists ("No data found" for 2 Jan for the admin login used).
- **Incomplete**: started but not submitted ("No Data Found", range 04/10/2026 to 02/01/2027).

Inside a checklist [help, not started by me]: custom fields first, sections as tabs, answers save by themselves, an Action icon per question, "Submit Audit" stays blocked until mandatory answers and proof are in, then a score / grade confirmation, and a PDF is mailed.

## 4. Verification [seen + help]

Four different things are called verification in Pulse:

| Mechanism | State in this account |
|---|---|
| Approval Workflow per template | Off on the templates looked at [seen] |
| Report Approvals tab | "No reports awaiting approval" [seen] |
| Quality Check (Submitted, Reviewed Once / Twice / Thrice, Accepted) | "No Data Found" [seen]; stages from [help] |
| A VERIFICATION section typed inside the ROUND OF 8 checklists | In use; in the one report opened, the same name was typed as filler and as reviewer [seen] |

Not documented anywhere by the vendor: reject / send back with a reason, a reviewer per level, who may close an Action. Editing a submitted report overwrites it with no version history [help]. 48 Actions open, 0 closed [seen].

## 5. Web and mobile differences

The Android app was **not seen on a device**. The mobile column is from vendor help pages and must be confirmed with screenshots (list in `04-open-questions.md`).

| Topic | Web [seen / help] | Android app [help only] |
|---|---|---|
| Purpose | Admin: templates, schedules, users, permissions, reports; filling is possible | Filling, actions, own work list |
| Home | Menu by module | "My Work"; Start New Inspection; Scheduled cards; Resume inspection; a "classic interface" switch |
| Start a checklist | Start Inspection: Anytime / Scheduled / Incomplete | Start New Inspection, or a Scheduled card; Work tab: Overdue / Today / No due date |
| Submit | "Submit Audit" button | Slide to submit; a "Pendency" list shows what is still missing |
| Location | Not asked | Location access is mandatory |
| Photos | File upload | Camera; gallery only if the schedule allows it |
| Offline | Not available | Fill offline, submit later, sync when online |
| Template building, schedules, users, permissions | Yes | Not described for mobile |
| Exports (CSV), analytics | Yes | Not described for mobile |

## 6. Still not known
- What the Android app really does when offline for long, when two people open the same checklist, and when the phone clock is wrong.
- How the app shows a returned / rejected checklist, if it can.
- Whether any site uses Quality Check or Approval Workflow today.
