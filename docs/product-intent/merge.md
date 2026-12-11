# Merge

- `PROD-MERGE-001` A PR is mergeable when CI passed on its head commit and each review thread, from a person or a bot, has an answer.
- `PROD-MERGE-002` CI passed when each check that GitHub requires for the PR passed, or, when GitHub requires no check, when each check run and each workflow run of the head commit passed.
- `PROD-MERGE-003` A review thread has an answer when it is resolved, or when the mission pushed a commit after the last comment of another author, replied after it, or both.
- `PROD-MERGE-004` When a PR is mergeable, telemetry delivers the fact that the PR is mergeable to its mission one time for each head commit, and the mission turns on auto-merge with `gh pr merge --auto`.
- `PROD-MERGE-005` With the merge gate `ask`, a mergeable PR shows `press m to allow the merge`, and telemetry delivers its mergeable fact only after `m` on the board writes the yes of the user.
- `PROD-MERGE-006` Only the merge that GitHub gives moves a payload to merged, and the yes of the user and the mergeable fact change no stage.
- `PROD-MERGE-007` The first prompt names, as preferences of the user, the work skill of the harness if the config names one, and the writing skill for each PR title, PR body, thread reply, and Issue text.
- `PROD-MERGE-008` With no `writing_skill` in the config, the first prompt gives the writing skill of Lander, `skills/lander-writing/SKILL.md`, at its end.
- `PROD-MERGE-009` The first prompt tells the mission to answer each review thread on its PR, and that a thread reply needs no approval of the user.
- `PROD-MERGE-010` The body of a PR, each comment on it, and each comment in its review threads is a `comment` row, and `w` on the board shows the last texts that the mission of the selected line wrote, newest first.
