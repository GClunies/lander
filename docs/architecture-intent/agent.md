# Agent

- `ARCH-AGENT-001` `launch` in `src/telemetry/launch.ts` is the one start of each kind of agent: it runs the checks of `lander doctor` for the Repo, makes the folder of the tab, starts the harness through the harness contract, and then writes the rows of the agent when the tab opens.
- `ARCH-AGENT-002` `recordAgent` in `src/core/agent.ts` writes the `agent` row and the rows of its subject in one transaction: the `work` rows, the `review_agent` row, or the `project_review` row with its `project_review_pull_request` rows.
- `ARCH-AGENT-003` `readAgents` in `src/core/agent.ts` gives each agent that runs, of each kind, so the board and telemetry watch, notify, and resume each kind with one code path.
- `ARCH-AGENT-004` Each `git worktree add` of a Repo holds a lock of the kernel on a file in the data folder with `lockf`, so two starts from the board, `lander start`, or `lander review` never add a worktree to one repo at the same time.
- `ARCH-AGENT-005` `prepareAgent` reads the target of a start one time, so the question of the gate `start_project` and the start have the same Issues.
- `ARCH-AGENT-006` `watchAgents` in `src/telemetry/agent.ts` is the one watch of the status of the agents that run, for the board and for telemetry.
- `ARCH-AGENT-007` `goToAgent` in `src/telemetry/agent.ts` is the one way to the tab of an agent, and its caller tells it if the agent is lost, so it waits for no status.
- `ARCH-AGENT-008` `agentState` in `src/telemetry/agent.ts` is the one function that decides the state of an agent on a line, from its contact, whether it took its first prompt, whether it has a signal whose delivery did not finish, whether telemetry can still resume it, which `canResume` decides, and what the line waits on, so the board, `lander status`, and the notification of telemetry always agree.
