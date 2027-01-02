# Questions for Rahul and the operations team (all together)

## A. The plan and the people
1. Please share the 20-day project plan document. I could not find it in Google Drive or ClickUp, so Days 1 to 6 were worked from the list in the brief.
2. Who is Rahul for this project (role, and what he decides)? Who answers for operations?
3. Who approves new paid services and new servers?

## B. How the checklists should work (operations)
4. Which checklists move first? Pulse has 105 active templates; the ROUND OF 8 checklists have the only schedules seen in use.
5. For each of those: who fills it, who does the first verification, who does the second? (roles, not names)
6. Is an agent's verification enough, or must a person confirm the final result? Who can overrule an agent?
7. When a checklist is returned, who corrects it and within how long?
8. Cut-off: how long after a slot ends can a checklist still be submitted? (Pulse shows 394 days on one schedule.)
9. Which answers must open an Action? Who owns it, by when, and who checks that it is closed? (Pulse: 48 open, 0 closed.)
10. Real limits: cold room, freezer, sanitizer strength and any other number a checklist checks.
11. Photos: camera only everywhere, or gallery allowed at some places? How long must photos be kept?
12. Must the filler be inside the site (location check)? What radius?
13. Languages needed on the phone (English, Hindi, other)?
14. Do any teams use Pulse's Quality Check or Approval Workflow today, or only the VERIFICATION section typed inside the checklist?
15. Reports: which Pulse exports and emails are really used each day or week?

## C. Evidence for Agent 1
16. What real data can Agent 1 read? (temperature loggers, attendance, cash / POS records, PACT, photos from the app.) Without a data source Agent 1 can only list a question as "a person must answer".
17. Should Agent 1 fill alone, or only pre-fill for a person to confirm?

## D. Android app: screenshots or a screen recording needed
Please record these on a phone with the Pulse app (a Field User login is best):
18. Home screen and the work list (Overdue / Today / No due date).
19. Starting a scheduled checklist and an anytime checklist.
20. Filling one of each kind of question: yes / no, number, photo, signature; adding a comment; raising an Action.
21. The "Pendency" list and the submit step (on a TEST checklist, or stop before the final slide).
22. Airplane mode: fill, submit, then go online (what the app shows while waiting and after sync).
23. Location permission refused: what the app does.
24. Gallery upload on a schedule where it is allowed and on one where it is not.
25. A returned or rejected checklist, if that exists in the app.
26. Phone models and Android versions used at outlets and at the factory.

## E. Technical decisions that need approval
27. Database and files: AWS (managed PostgreSQL + S3) or a new separate Supabase project? Both cost money; nothing is created until you choose.
28. A new private GitHub repository for this system (name?), or keep it inside the dashboard repository?
29. Android: native Kotlin (my recommendation) or React Native?
30. Pulse API key: may I use one, read-only, to copy the 105 templates into our format for migration planning?
31. Please reconnect the AWS connector if you want the existing AWS resources listed.
32. The `gh` command is not installed on this PC; pull requests work without it through the app. Install it or leave it?

## F. Still open from the first discovery report
33. The 11 check items at the end of the first report (Pulse plan and API access, mobile app details, who closes Actions, and the local "Unsaved Work Found" draft notice on Create Template) are still open.
