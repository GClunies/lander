# QA

- `PROD-QA-001` When the merge commit of a payload is live on a rung, telemetry gives the mission that fact, and the harness chooses how to run the QA.
- `PROD-QA-002` The first prompt states what done means for QA on a rung: the live change meets each acceptance criterion of its Issue there, with no failure and no warning.
- `PROD-QA-003` For each rung, the first prompt states the QA that the team prefers: the skill, the command, or the instructions file of its `qa` part, the `qa_skill` of the harness for a rung with no `qa` part, or no method when the config names no QA skill.
- `PROD-QA-004` `lander qa report <issue> <rung> pass|fail` writes one `qa_run` row for the merge commit of the payload of the Issue that is live on the rung, with one `evidence` row for each line of the evidence on stdin.
- `PROD-QA-005` Each line of the evidence is one JSON object with the keys `command` and `output`, and Lander skips each empty line.
- `PROD-QA-006` Lander refuses a report with no evidence, a report with a line that is not such an object, and a report for a rung where the merge commit is not live or has a report already, and a refused report writes no row.
- `PROD-QA-007` The first prompt tells the mission to post the evidence to the Issue in one comment with the writing skill for Issue text, because the harness loads the writing skill.
- `PROD-QA-008` After a QA pass on a rung, the merge commit waits for the next rung, and telemetry gives the fact that it can go there when that rung has a promotion.
- `PROD-QA-009` After a QA failure, the board shows `QA failed`, and telemetry writes the next PR that closes the Issue of the payload as a fix PR.
- `PROD-QA-010` Telemetry reads a closed Issue again while its payload is not in a final stage, so a fix PR links to the Issue that GitHub or Linear closed at the merge of the change PR.
- `PROD-QA-011` After the merge of a fix PR, its merge commit climbs again from the first rung.
- `PROD-QA-012` A payload is landed only after a QA pass on the last rung of its Repo, and the board shows `landed`.
- `PROD-QA-013` Telemetry closes the Issue of a landed payload one time when GitHub or Linear did not close it, so an Issue that the user opens again stays open.
