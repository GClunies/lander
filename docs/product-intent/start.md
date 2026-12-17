# Start

- `PROD-START-001` The line of an agent shows its status from the time its tab opens, so a trust dialog that the harness shows before it has a session shows as `needs you`.
- `PROD-START-002` A start whose tab closes before the harness has a session fails with the reason, and its Issue, its Project, or its PR has no agent again.
- `PROD-START-003` `lander start` and `lander plan` print the tab of the agent when it opens, and they end when the harness has a session, or with the reason when it has none.
