# Plan

- `ARCH-PLAN-001` An agent is a plan agent when it has a `plan` row, and a plan agent has no `work` row.
- `ARCH-PLAN-002` Whether a plan agent runs comes only from the rows: no agent with a higher ID has a `work` row of its Issue, or of an Issue of its Project in its Repo.
- `ARCH-PLAN-003` `readAgents` gives each plan agent that runs, so the board and telemetry watch it, notify for it, and resume it with the code of each agent.
