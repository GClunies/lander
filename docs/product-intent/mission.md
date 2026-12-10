# Mission

- `PROD-MISSION-001` `lander mission start <issue>` starts a mission for the Issue with that key or URL, and `lander mission start --repo <repo> "<text>"` starts a mission for a request with no Issue in the Repo of that name.
- `PROD-MISSION-002` A start makes a worktree on the new branch `lander/<name>` from the HEAD of the Repo, opens one Rex tab there with the `command` of the harness of `mission.harness`, and writes one `mission` row and one `payload` row.
- `PROD-MISSION-003` The first prompt gives the Issue with its body, or the request, and states what done means, that only signals move the payload, and that the mission splits the work into as many parallel parts as possible.
- `PROD-MISSION-004` A start gives the `work_skill` of the harness to the harness contract when the config names one, and the adapter loads the skill in the way of its harness.
- `PROD-MISSION-005` Lander sends no stage prompt, states no method and no rule about when a mission uses subagents, and opens no Rex tab for a probe.
- `PROD-MISSION-006` A start for an Issue that has a mission, for an Issue that is not in the database, or for a Repo that is not in `config.toml` fails with the reason and opens no tab.
- `PROD-MISSION-007` The name of a Repo is the last part of its path in `config.toml`, for example `data` for `~/repos/data`.
- `PROD-MISSION-008` `shift+enter` on the board starts a mission for the selected Issue when it has no mission, and the footer shows the result of the start until the next key.
- `PROD-MISSION-009` The line of an Issue or of a request whose mission runs shows the status of the mission from the harness contract: `working`, `idle`, `needs you` with the reason of the harness, or `lost contact` when the tab is gone or the program of the tab exited.
- `PROD-MISSION-010` A trust dialog or a permission prompt of the harness shows as `needs you`, and Lander does not answer it.
- `PROD-MISSION-011` `t` moves the focus of Rex to the tab of the mission of the selected line.
- `PROD-MISSION-012` A payload with no Issue shows last in the `No Project` group of its Repo with its request as the title, and the filter matches its request.
- `PROD-MISSION-013` A mission runs until each of its payloads is landed, or merged in a Repo with no QA rungs, and the board shows no status for a mission that does not run.
- `PROD-MISSION-014` Telemetry delivers each signal of a payload that it saw after the start of the mission, from the Issue of the payload, from its PRs, or from a promotion PR that carries it, as the fact and its link, and it writes one `delivery` row for each signal.
- `PROD-MISSION-015` Telemetry delivers only while the status of the mission is `working` or `idle`, and it holds each signal while the mission needs the user or is lost.
- `PROD-MISSION-016` Telemetry never delivers one signal two times to one mission, because it writes the `delivery` rows before the delivery and removes them only when the delivery fails.
