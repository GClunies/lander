# Start

- `PROD-START-001` The line of an agent shows its state from the time its tab opens, so a trust dialog that the harness shows before it has a session shows as `! needs you`, and an agent whose harness status is `idle` before it takes its first prompt shows `● working`.
- `PROD-START-002` A start whose tab closes before the harness has a session fails with the reason, and its Issue, its Project, or its PR has no agent again.
- `PROD-START-003` When the tab of the agent opens, `lander start` prints the name that Lander gave the tab, the label of its Rex session, and its block ID, and then one line that says it waits for the session of the agent and that the agent tab can ask a question first.
- `PROD-START-004` `lander start` ends with 0 and one line that names the session when the harness has a session, or with 1 and the reason when it has none.
- `PROD-START-005` `lander start` does not move the focus to the agent tab, because an agent often runs it while the user works in another tab.
