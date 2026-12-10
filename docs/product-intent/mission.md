# Mission

- `PROD-MISSION-001` `lander mission start <issue>` starts a mission for the Issue with that key or URL, and `lander mission start --repo <repo> "<text>"` starts a mission for a request with no Issue in the Repo of that name.
- `PROD-MISSION-002` A start makes a worktree on the new branch `lander/<name>` from the HEAD of the Repo, opens one Rex tab there with the `command` of the harness of `mission.harness`, and writes one `mission` row and one `payload` row.
- `PROD-MISSION-003` The first prompt gives the Issue with its body, or the request, and states what done means, that only signals move the payload, and that the mission splits the work into as many parallel parts as possible.
- `PROD-MISSION-004` A start gives the `work_skill` of the harness to the harness contract when the config names one, and the adapter loads the skill in the way of its harness.
- `PROD-MISSION-005` Lander sends no stage prompt, states no method and no rule about when a mission uses subagents, and opens no Rex tab for a probe.
- `PROD-MISSION-006` A start for an Issue that has a mission, for an Issue that is not in the database, or for a Repo that is not in `config.toml` fails with the reason and opens no tab.
- `PROD-MISSION-007` The name of a Repo is the last part of its path in `config.toml`, for example `data` for `~/repos/data`.
