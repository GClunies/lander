# Project mission

- `PROD-PROJECT-MISSION-001` `shift+enter` on a Project line of the board starts one mission for the open Issues of the Project in that Repo that have no mission, and `lander mission start --project <project>` does the same for the Project with that title or URL.
- `PROD-PROJECT-MISSION-002` When the gate `start_project` of the Repo is `ask`, the start first asks a question that states the count of Issues, and only `y` on the board or at the prompt of `lander mission start` starts the mission.
- `PROD-PROJECT-MISSION-003` When the gate `start_project` of the Repo is `auto`, the start asks no question.
- `PROD-PROJECT-MISSION-004` A gate of a Repo whose `github` list names more than one GitHub repository is `ask` when the tables of one of them give `ask`, and a Repo with no GitHub repository gets the gate of `[gates]` and of its `.lander.toml`.
- `PROD-PROJECT-MISSION-005` The mission has one `payload` row for each of its Issues, and the line of each Issue shows the stage of its own payload and the status of the one mission.
- `PROD-PROJECT-MISSION-006` The first prompt gives each Issue with its body and its blocked-by links, states that each payload is done when its change meets each acceptance criterion of its Issue, and fixes two results: one PR for each Issue, and no Rex tab for a subagent.
- `PROD-PROJECT-MISSION-007` The first prompt names the ready payloads, which are the payloads that no open Issue with no merged PR blocks.
- `PROD-PROJECT-MISSION-008` When no Issue of the mission has a blocked-by link, the first prompt tells the mission to help the user define the links in the Tracker before the work starts.
- `PROD-PROJECT-MISSION-009` When the `probes` of the harness state that it has no subagents, the first prompt says to execute the payloads one at a time, and Lander has no code that divides the work or that starts a subagent.
- `PROD-PROJECT-MISSION-010` When a PR merges, telemetry writes one signal for the Issue of each payload with no PR that the Issue of the PR blocks and that no Issue blocks now, and it delivers the signal to the mission of that payload as the fact that the payload is ready.
- `PROD-PROJECT-MISSION-011` A Project start fails with the reason and opens no tab when no Project or two Projects have the title, when the Project has no open Issue with no mission in the Repo, or when its Issues are in more than one Repo and the start names no Repo.
