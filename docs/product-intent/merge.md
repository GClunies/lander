# Merge

- `PROD-MERGE-001` A PR is mergeable when CI passed on its head commit and each review thread, from a person or a bot, has an answer.
- `PROD-MERGE-002` CI passed when each check that GitHub requires for the PR passed, or, when GitHub requires no check, when each check run and each workflow run of the head commit passed.
- `PROD-MERGE-003` A review thread has an answer when it is resolved, or when the agent pushed a commit after the last comment of another author, replied after it, or both.
- `PROD-MERGE-004` When a PR is mergeable, telemetry delivers the fact `PR <number> is mergeable: CI passed, and each review thread has an answer` to its agent one time for each head commit, with the merge gate `ask` and with `auto`.
- `PROD-MERGE-005` With the merge gate `ask`, the first prompt tells the agent to ask the user in its tab, with yes and no and with its own tool for a question, whether to turn on auto-merge when the mergeable fact of a change PR or a fix PR comes, to run `gh pr merge --auto` only after a yes, after a no to leave the merge to the user, and to ask no merge question for a promotion PR, because the gate `promote_prod` gives the yes of a promotion to prod and a promotion to another rung needs no yes.
- `PROD-MERGE-006` Only the merge that GitHub gives moves an Issue or request to merged, and the answer of the user and the mergeable fact change no stage.
- `PROD-MERGE-007` The first prompt names, as preferences of the user, the work skill of the harness if the config names one, and the writing skill for each PR title, PR body, thread reply, and Issue text.
- `PROD-MERGE-008` With no `writing_skill` in the config, the writing skill is `lander-writing`, and the first prompt names it with the command that installs it, `npx skills add GClunies/lander --skill lander-writing -g -a universal -y`, and gives no text of the skill.
- `PROD-MERGE-009` The first prompt tells the agent to answer each review thread on its PR, and that a thread reply needs no approval of the user.
- `PROD-MERGE-010` The body of a PR, each comment on it, each comment in its review threads, and each comment on an Issue whose agent runs is a `comment` row, and `w` on the board shows the last texts that the agent of the selected line wrote, newest first, each with its place, for example `PR 12`, `a thread on PR 12`, or `Issue DATA-41`.
- `PROD-MERGE-011` With the merge gate `auto`, the first prompt tells the agent to turn on auto-merge with `gh pr merge --auto` when the mergeable fact comes, so that GitHub decides the merge.
- `PROD-MERGE-012` The board asks no question about a merge, and an agent that asks the user whether to turn on auto-merge shows `needs you` with the reason of its harness, as for each question of an agent.
- `PROD-MERGE-013` Lander never changes the merge gate in `config.toml`, so the user stops the merge questions of the agents of a Repo with `merge = "auto"` in `config.toml` or the config menu.
