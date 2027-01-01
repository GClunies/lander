# Project

- `PROD-PROJECT-001` `shift+enter` on a Project line of the board starts one agent for the open Issues of the Project in that Repo that have no agent, and `lander start --project <project>` does the same for the Project with that title or URL, with the Issues of the Repos of `config.toml` only.
- `PROD-PROJECT-002` When the gate `start_project` of the Repo is `ask`, the start first asks a question that states the count of Issues, and only `y` on the board or at the prompt of `lander start` starts the agent.
- `PROD-PROJECT-003` When the gate `start_project` of the Repo is `auto`, the start asks no question.
- `PROD-PROJECT-004` A gate of a Repo whose `github` list names more than one GitHub repository is `ask` when the tables of one of them give `ask`, and a Repo with no GitHub repository gets the gate of `[gates]` and of its `.lander.toml`.
- `PROD-PROJECT-005` The agent has one `work` row for each of its Issues, and the line of each Issue shows its own stage and the state of the one agent for that stage (`PROD-AGENT-037`).
- `PROD-PROJECT-006` The first prompt gives each Issue with its body and its blocked-by links, states that each Issue is done when its change meets each acceptance criterion of the Issue, and fixes two results: one PR for each Issue, and no Rex tab for a subagent.
- `PROD-PROJECT-007` The first prompt names the ready Issues, which are its Issues that no open Issue with no merged PR blocks.
- `PROD-PROJECT-009` When the `subagents` of the harness state that it has no subagents, the first prompt says to execute the Issues one at a time, and Lander has no code that divides the work or that starts a subagent.
- `PROD-PROJECT-010` When a PR merges, telemetry writes one signal for each Issue of an agent with no PR that the Issue of the PR blocks and that no Issue blocks now, and it delivers the signal to the agent of that Issue as the fact that the Issue is ready.
- `PROD-PROJECT-011` A Project start fails with the reason and opens no tab when no Project or two Projects have the title, when the Project has no open Issue with no agent in the Repo, or when its Issues are in more than one Repo and the start names no Repo.
- `PROD-PROJECT-021` The first prompt states that the agent owes each Issue of the Project that it gives, and asks the user in its tab how to go on instead of dropping an Issue or meeting only part of its acceptance criteria because the Issue looks hard or too large (`PROD-AGENT-044`).
- `PROD-PROJECT-022` Each Issue of a Project agent gets the started status (`PROD-TRACKER-033`) only while no open Issue with no merged PR blocks it, so a blocked Issue keeps its status until its last blocker closes or merges, and then gets the started status.
