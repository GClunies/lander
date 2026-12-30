# Metrics

- `ARCH-METRICS-001` `readMetrics` in `src/core/metrics/read.ts` reads the facts of each agent from the rows of `agent`, `agent_end`, `review_agent`, `work`, `agent_state`, `agent_resume`, `qa_run`, and `pull_request` in one read transaction, so the counts come only from SQLite and survive each restart of telemetry or of the board.
- `ARCH-METRICS-002` The pure function `report` in `src/core/metrics/measure.ts` computes each measure from the facts, the range, and the time now, and `src/cli/metrics.ts` only parses the flags and prints the report.
- `ARCH-METRICS-003` An agent ends at its first `agent_end` row, and runs while it has none, and a review agent of a PR runs while `readAgents` gives it, and else has an unknown end, because the review queue derives the end of a review from the rows of its PR and keeps no time of it.
- `ARCH-METRICS-004` A state of an agent runs from its `agent_state` row to the next row of the agent, or to the end of the agent, or to now while the agent runs, the newest state of an agent with an unknown end has no time, and the time from the start of the agent to its first row is not observed.
- `ARCH-METRICS-005` A `needs_you` row is a stop when the newest row of the agent before it that is not `unobserved` is not `needs_you`, so the `unobserved` row of a clean stop of telemetry does not split one stop in two.
- `ARCH-METRICS-006` The groups of the report follow `harnessNames` of `src/core/config/user-file.ts`, and no code of the metrics branches on the name of a harness.
- `ARCH-METRICS-007` No code reads the measures of `lander metrics` or the stage names of `agent_state` to decide a stage or a state.
- `ARCH-METRICS-008` An Issue or request that an agent keeps in `work` was done at the time of `doneAt` in `src/core/done.ts`, the time of its record in `readDone` of `lander landed`, and an Issue of an `agent_end` row was done at its `done_at`, or its agent ended before it was done when its `done_at` is null.
