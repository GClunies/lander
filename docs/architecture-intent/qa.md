# QA

- `ARCH-QA-001` The stage `qa` gives the merge commit, its PR, and the rung where the commit waits for its QA report, so `recordQaReport` in `src/core/rungs/qa.ts` reads the live commit from the function `stage`, and the `deployment` row is the proof that the commit is live.
- `ARCH-QA-002` `src/cli/qa.ts` parses the evidence on stdin one time into typed `Evidence`, and the type `QaReport` holds one or more items of evidence.
- `ARCH-QA-003` The agent posts the evidence to the Issue, and Lander posts no text to a Tracker except the title and the body of an edit or a create of an Issue that the user makes from the board or the `lander` CLI, and the summary and the body of an edit of a Project that the user makes from the board.
- `ARCH-QA-004` The close of an Issue and each status that Lander sets are writes, and they go to the Tracker through the type `Writers` of `src/telemetry/tracker/send.ts` as each other write does.
- `ARCH-QA-005` For an open Issue in either final stage, `close_issue = "ask"` lets the board queue the confirmed close with `addEdit`, while `auto` lets telemetry queue the same change with `deriveWrite` and the source ID `closed:<tracker>:<ID of the Issue in the Tracker>` of the `write` row prevents a second automatic close.
- `ARCH-QA-006` `linkPullRequest` writes a PR of an Issue or request that has a merged PR with the role `fix`.
- `ARCH-QA-007` `recordQaReport` writes the `qa_check` of the rung in the config into `qa_run.qa_check`, so the report holds what its rung needs, and a later change of the config does not change it.
- `ARCH-QA-008` A `qa_check_run` row is the one run of the QA check of the `qa_run` row that is its key, so a run for one commit or rung never passes another, and only telemetry writes it, through `recordQaCheck` in `src/core/rungs/qa.ts`, with the exit code or the failure `timeout` or `launch` that `runCommand` in `src/harness/command.ts` gives.
- `ARCH-QA-009` The stage `qa-check` gives the climb and the command and the `qa_run` ID of the QA check, so telemetry reads the check to run from the function `stage`, and a check with a `qa_check_run` row never runs again.
