# Request

- `ARCH-REQUEST-001` `launch` writes the branch that it made, the branch prefix of the Repo and then the name, for the worktree of an agent to `agent.branch`, and an agent at a detached HEAD has no branch.
- `ARCH-REQUEST-002` Lander links a PR to a request only by typed data: the start for a PR writes the PR that its argument names as the change PR of the request in the transaction of its `work` row, and telemetry links each PR whose head branch that GitHub gives is the `agent.branch` of the request.
- `ARCH-REQUEST-003` Each poll reads the PRs of that branch in each GitHub repository of the Repo of the agent while the request is not in a final stage, and it writes each new PR as a change PR or a fix PR of the request with one signal.
