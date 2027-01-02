# Glossary

Code and docs use each word with the one meaning below.

| Word | Meaning |
|---|---|
| Lander | The product, and its TUI board. |
| agent | A harness that Lander starts on one Project, Issue, request, or PR. Lander shows it on the board and sends it signals. Any agent can run the `lander` CLI. |
| request | The text of work with no Issue, as `lander start --repo <repo> "<text>"` gives it. Each Issue or request of an agent has its own PR and its own climb up the rungs. |
| subagent | A helper that the harness of an agent starts in the session of that agent. A subagent has no Rex tab. |
| telemetry | The background process that polls GitHub and Linear, stores signals, and sends agents the signals that need action. |
| rung | One environment of a Repo: dev, staging, or prod. |
| owner | The GitHub user or organization of the first GitHub repository of a Repo in `config.toml`, for example `crexi` for `crexi/data`, in any case, so `Crexi/web` has the same owner. The board shows each Repo under the line of its owner, and the Repos with no GitHub repository under `No owner`. |
| signal | A fact from GitHub, Linear, or Lander, for example a failed check on a PR or an Issue that is ready. Telemetry stores each signal and delivers it only when the agent must act. Only signals from GitHub and Linear move an Issue or request to its next stage. |
| stage | The place of an Issue or request on its climb up the rungs, for example `ci`, `mergeable`, or `landed`. A stage belongs to an Issue or request. Lander computes the stage from the rows of the database and does not store it. |
| status | The value that the Tracker stores on an Issue for where its work is, under a name that the team or GitHub gives it: the built-in issue status of a GitHub Issue, or the workflow state of a Linear Issue, for example `In review`. The Status of a GitHub Project, with a capital S, is the value of the Status field of the item of an Issue in that Project. A status is not the stage, and no stage reads it. |
| phase | The type that the Tracker stores with the status of an Issue: Triage, Backlog, Planned, Started, Completed, Cancelled, or Duplicate. It comes from the type of the Linear workflow state or the category of the GitHub issue status, never from the name of the status. A phase is not the stage, and no stage reads it. |
| started status | The status that Lander sets on an Issue when its agent starts: the first issue status of the category `started` for a GitHub Issue, or the workflow state of the rule of the team for the event `start` with no target branch for a Linear Issue. It is a status, not the phase Started and not the stage `started`. |
| gate | A stop that Lander adds before a step. The value of a gate is `ask` or `auto`. With `ask`, the step waits for the yes of the user. For `merge`, `post_review`, and `end_agent`, the agent asks the user in its tab. For `close_issue`, the user confirms in the detail pane of the Issue on the board. With `auto`, the step goes on. The six gates are `merge`, `promote_prod`, `start_project`, `post_review`, `end_agent`, and `close_issue`. |
| merge action | What the `Do:` line of a mergeable signal tells the agent to do: ask the user, turn on auto-merge with `gh pr merge --auto`, or leave the merge to the user. Lander gives it from the merge answers and the merge gate at the time that telemetry writes the signal. |
| merge answer | The answer of the user to the merge question of an agent: this PR only, every PR of this Repo, or no. The agent records it with `lander merge answer`, and Lander keeps it in its database. No agent asks again about a PR with an answer, and after the answer every PR of this Repo, no agent of that Repo asks again. |
| QA check | The command that the `qa_check` key of a rung names. After a QA pass on the rung, telemetry runs it against the live deploy, and the rung passes only when it exits with 0. |
| workflow run that a merge started | A workflow run of the event `push` on the merge commit of a PR. A run of another event on that commit, for example `schedule` or `workflow_run`, is not one. |
| landed | The last stage of an Issue or request. An Issue or request is landed after its PR passes CI, gets its approvals, merges, deploys, and passes QA on each rung of its Repo, and after each workflow run that its merge started passed. |
| done | An Issue or request in a final stage: landed, or merged in a Repo with no QA rungs after each workflow run that its merge started passed. The agent gets one done fact for each Issue or request when it is done. |
| given up | An Issue or request whose agent ended before it was done: the Issue closed or was deleted in its Tracker with no PR, or the user ended the agent by hand before the Issue was done. The Issue can start again with a new agent. |
| follow-up | A piece of work that an agent leaves open on its Issue: what is open, and the title of the Issue that it proposes. It proposes work for Lander or an agent, never a step for the user. The agent adds it with `lander follow-up` before it ends, and the detail pane of the Issue shows it after the end. |
| closing report | The last text of an agent in its tab when its work is done: `Done` on the first line, then what landed. The report of a request, or of a PR that an agent took over, also names what is still open, one line each, because it has no detail pane for a follow-up. `lander end` stores it, and the texts of the agent show it after the end. |
| write | One change that Lander makes to an Issue or a Project in GitHub or Linear: an edit of one field, the create of an Issue, or the delete of an Issue or a Project, which the user makes from the board or the `lander` CLI, the move of a sub-issue to another parent, which only a re-wire makes, or the started status, the status of a rung, the automatic close of a done Issue, or "Done", which telemetry derives. The outcome of a write is done, skipped, or failed. A write with no outcome yet is pending. |
| draft | The text of an edit of the user of a title or a body of an Issue, or of a summary or a body of a Project, that a read of the Tracker does not show yet, with the text that the edit started from. Lander keeps it in SQLite until the write that saves it is done, or until the user discards it. |
| link | A tie between two Issues, or between an Issue and a Project, that the Tracker keeps: a blocked-by link, the link of a parent and its sub-issue, or the membership of an Issue in a Project. |
| sub-issue | An Issue with a parent: another Issue of the same Tracker that holds it. An Issue has one parent at most. |
| re-wire | The writes that Lander queues before a delete, so that the links of other Issues stay: each Issue that the deleted Issue blocks gets each of its blockers, each sub-issue moves to the parent of the deleted Issue or to no parent, and each Issue of a deleted Project moves to another Project or out of the Project. |

## Words to avoid

Code and docs outside this file do not use the words in the left column. `bun run lint` fails on each word, and on its plural. The words of another program are exempt: a command-line flag such as `--task`, and text in a code span or a code block of a Markdown file. The check skips docs/audits, docs/proof.md, the tests of old migrations in tests/core/database/old-migration.test.ts, and each line marked `terminology: keep`, which names an old config key or a field of a Rex or Flywheel event.

| Avoid | Write |
|---|---|
| mission | agent |
| payload | Issue or request |
| probe | subagent |
| worker | agent, or subagent for a subagent of an agent |
| task | Issue or request |
