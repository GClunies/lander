# Start

- `ARCH-START-001` `launch` writes the `agent` row with its tab and no session when the tab opens, and `recordSession` writes the session when the harness gives it.
- `ARCH-START-002` When the harness gives no session, `forgetAgent` removes the `agent` row in one transaction with each row that names it through a foreign key at any depth, for example a PR that telemetry linked to its Issue or request, so the removal never fails on a foreign key and the target of the start can start again.
- `ARCH-START-003` The process that starts an agent writes its session, so the board and `lander start` each wait for the session of their starts.
- `ARCH-START-004` `watchAgents` starts a new watch when the harness of an agent gives its session, and the new watch goes on from the last contact of the tab.
- `ARCH-START-005` Telemetry delivers no signal to an agent with no session and does not resume it.
- `ARCH-START-006` `openDatabase` runs each migration with the foreign keys off and commits it only when `PRAGMA foreign_key_check` finds no broken reference, because a migration can rebuild a table that other tables reference.
- `ARCH-START-007` `goToAgent` for a lost agent with no session, whose start process stopped before its harness gave the session, closes its tab, where a tab that is gone counts as closed, and then removes it with `forgetAgent`, so its work can start again, and a close that fails keeps the rows, so no tab stays with no agent.
