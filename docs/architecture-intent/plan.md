# Plan

- `ARCH-PLAN-001` A mission is a plan mission when it has a `plan` row, and a plan mission has no `payload` row.
- `ARCH-PLAN-002` Whether a plan mission runs comes only from the rows: no mission with a higher ID has a payload of its Issue, or of an Issue of its Project in its Repo.
- `ARCH-PLAN-003` `readMissions` gives each plan mission that runs, so the board and telemetry watch it, notify for it, and resume it with the code of each mission.
