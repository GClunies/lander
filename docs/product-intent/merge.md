# Merge

- `PROD-MERGE-001` A PR is mergeable when CI passed on its head commit and each review thread, from a person or a bot, has an answer.
- `PROD-MERGE-002` CI passed when each check that GitHub requires for the PR passed, or, when GitHub requires no check, when each check run and each workflow run of the head commit passed.
- `PROD-MERGE-003` A review thread has an answer when it is resolved, or when the agent pushed a commit after the last comment of another author, replied after it, or both.
- `PROD-MERGE-004` When a PR is mergeable and its merge gate is `auto` or the user said yes, telemetry delivers the fact that the PR is mergeable to its agent one time for each head commit, and the agent turns on auto-merge with `gh pr merge --auto`.
- `PROD-MERGE-005` With the merge gate `ask`, a mergeable PR reads `● merge?` and shows `press m: auto-merge?`, `m` on its line or in its detail pane asks whether the PR auto-merges with the name of the PR and of its GitHub repository and the answers yes and no, and telemetry delivers its mergeable fact only after a yes.
- `PROD-MERGE-006` Only the merge that GitHub gives moves an Issue or request to merged, and the answer of the user and the mergeable fact change no stage.
- `PROD-MERGE-007` The first prompt names, as preferences of the user, the work skill of the harness if the config names one, and the writing skill for each PR title, PR body, thread reply, and Issue text.
- `PROD-MERGE-008` With no `writing_skill` in the config, the first prompt gives the writing skill of Lander, `skills/lander-writing/SKILL.md`, at its end.
- `PROD-MERGE-009` The first prompt tells the agent to answer each review thread on its PR, and that a thread reply needs no approval of the user.
- `PROD-MERGE-010` The body of a PR, each comment on it, each comment in its review threads, and each comment on an Issue whose agent runs is a `comment` row, and `w` on the board shows the last texts that the agent of the selected line wrote, newest first, each with its place, for example `PR 12`, `a thread on PR 12`, or `Issue DATA-41`.
- `PROD-MERGE-011` After a no, telemetry never delivers the mergeable fact of the PR, the board asks no more about the PR, also after a restart, and its line says that the user merges the PR on GitHub.
- `PROD-MERGE-012` Each other key, also `y` or `n` with ctrl or meta, closes the question with no answer, so the line keeps asking.
- `PROD-MERGE-013` Lander never changes the merge gate in `config.toml`, so the user stops the questions for a Repo with `merge = "auto"` in `config.toml` or the config menu.
- `PROD-MERGE-014` A mergeable fact that telemetry wrote while the merge gate of the PR was `auto` waits while the PR asks, goes to the agent after a yes, and never goes after a no.
- `PROD-MERGE-015` An answer goes only to the PR that the question names, and never replaces an earlier answer, for example from another board.
