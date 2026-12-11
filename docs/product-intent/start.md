# Start

- `PROD-START-001` The line of a mission shows its status from the time its tab opens, so a trust dialog that the harness shows before it has a session shows as `needs you`.
- `PROD-START-002` A start whose tab closes before the harness has a session fails with the reason, and its Issue, its Project, or its PR has no mission again.
- `PROD-START-003` `lander mission start` and `lander mission plan` print the tab of the mission when it opens, and they end when the harness has a session, or with the reason when it has none.
