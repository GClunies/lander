# Start

- `ARCH-START-001` `launch` writes the `mission` row with its tab and no session when the tab opens, and `recordSession` writes the session when the harness gives it.
- `ARCH-START-002` When the harness gives no session, `forgetMission` removes the `mission` row in one transaction with each row that names it through a foreign key at any depth, for example a PR that telemetry linked to its payload, so the removal never fails on a foreign key and the target of the start can start again.
- `ARCH-START-003` The process that starts a mission writes its session, so the board, `lander mission start`, and the auto start of telemetry each wait for the session of their starts.
- `ARCH-START-004` `watchMissions` starts a new watch when the harness of a mission gives its session, and the new watch goes on from the last contact of the tab.
- `ARCH-START-005` Telemetry delivers no signal to a mission with no session and does not resume it.
- `ARCH-START-006` `openDatabase` runs each migration with the foreign keys off and commits it only when `PRAGMA foreign_key_check` finds no broken reference, because a migration can rebuild a table that other tables reference.
