# QA

- `PROD-QA-001` When the merge commit of an Issue or request is live on a rung, telemetry gives the agent that fact, and the harness chooses how to run the QA.
- `PROD-QA-002` The first prompt states what done means for QA on a rung: the live change meets each acceptance criterion of its Issue there, with no failure and no warning.
- `PROD-QA-003` For each rung, the first prompt states the QA that the team prefers: the skill, the command, or the instructions file of its `qa` part, the `qa_skill` of the harness for a rung with no `qa` part, or no method when the config names no QA skill.
- `PROD-QA-004` `lander qa report <issue> <rung> pass|fail` writes one `qa_run` row for the merge commit of the Issue that is live on the rung, with one `evidence` row for each line of the evidence on stdin.
- `PROD-QA-005` Each line of the evidence is one JSON object with the keys `command` and `output`, and Lander skips each empty line.
- `PROD-QA-006` Lander refuses a report with no evidence, a report with a line that is not such an object, and a report for a rung where the merge commit is not live or has a report already, and a refused report writes no row.
- `PROD-QA-007` The first prompt tells the agent to post the evidence to the Issue in one comment with the writing skill for Issue text, because the harness loads the writing skill.
- `PROD-QA-008` After a QA pass on a rung, the merge commit waits for the next rung, and telemetry gives the fact that it can go there when that rung has a promotion.
- `PROD-QA-009` After a QA failure, the board shows `QA failed`, and telemetry writes the next PR that closes the Issue as a fix PR.
- `PROD-QA-010` Telemetry reads a closed Issue again while it is not in a final stage, so a fix PR links to the Issue that GitHub or Linear closed at the merge of the change PR.
- `PROD-QA-011` After the merge of a fix PR, its merge commit climbs again from the first rung.
- `PROD-QA-012` An Issue or request is landed only after a QA pass on the last rung of its Repo, and a pass of the QA check of that rung when it has one, and after each workflow run that its merge started passed, and the board shows `landed`.
- `PROD-QA-013` When an open Issue is done, with or without QA rungs, `close_issue = "ask"` leaves it for the user to close on the board (`PROD-BOARD-089`), while `auto` lets telemetry close it once, as Completed in GitHub or in the first completed status of its Linear team, so it stays open if the user reopens it.
- `PROD-QA-014` After a QA pass on a rung with a `qa_check`, telemetry runs that command one time in the folder of the Repo, with the merge commit as its last argument and a limit of 60 seconds, and the command comes from the `.lander.toml` at the time of the report, never from the evidence of the agent.
- `PROD-QA-015` A rung with a `qa_check` passes only when the QA report passes and the QA check exits with 0, so another exit code, a timeout, or a shell that cannot start is a QA failure whose reason gives that cause, and a QA check that passes never makes a failed QA report pass.
- `PROD-QA-016` The board shows `QA check` while the check waits for its run, then Lander signals the result with `Do: Nothing now: the next rung or the end of the work follows.` for a pass or `Do: Find the cause, and open a fix PR.` for a failure.
