# dreem Clock

Phone clocking for farm teams: the attendance module of the dreem Hub. Supervisors scan workers' NFC cards in and out, scan the block tag at each block entrance, and close the day in minutes. The office approves each team's day and exports hours for payroll (SimplePay).

- Web app (PWA), offline first. Card reading uses Web NFC, which works in Chrome on Android phones with NFC switched on.
- Same Firebase project, sign-in (staff name + 6-digit PIN) and account folders (`orgs/{org}/…`) as dreem Chat.
- Uses the Planner's farms, teams, blocks and job types (activities).

## Files
- `js/day.js`: pure logic that turns scans into each worker's day (segments, travel, gap rules, transfers, exceptions, CSV). Tests: `node js/day.test.mjs`.
- `js/store.js`: every Firestore read and write (one door to the backend).
- `js/nfc.js`: card and tag reading, beep and vibrate.
- `js/ui.js`: screens (Team, Roll call, Close day, Office).
- `firestore.clock.rules`: the security rules block to add inside `match /orgs/{org}`.
- `test/ui_test.py`: browser test of the whole flow against an in-memory Firebase stand-in.

## Access
Owner › Office › Access sets each staff member to Supervisor or Office (`staff.clock`). The owner and managers are always Office.
