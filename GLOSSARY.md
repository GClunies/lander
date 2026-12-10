# Glossary

Code and docs use each word with the one meaning below.

| Word | Meaning |
|---|---|
| Lander | The product, and its TUI board. |
| mission | One agent in one Rex tab. It plans or executes one payload or many, for example a full Project. |
| payload | One unit of work in a mission: one Issue, or one task with no Issue. Each payload has its own PR and its own climb up the rungs. |
| probe | A subagent of a mission. A probe has no Rex tab. |
| telemetry | The background process that polls GitHub and Linear, stores signals, and delivers them to missions. |
| rung | One environment of a Repo: dev, staging, or prod. |
| signal | One change in GitHub or Linear that telemetry saw, for example a failed check on a PR. Only a signal moves a payload to its next stage. |
| landed | The last stage of a payload. A payload is landed after its PR passes CI, gets its approvals, merges, deploys, and passes QA on each rung of its Repo. |

## Words to avoid

Code and docs outside this file do not use the words in the left column. `bun run lint` fails on each word, and on its plural. The words of another program are exempt: a command-line flag such as `--task`, and text in a code span or a code block of a Markdown file.

| Avoid | Write |
|---|---|
| worker | mission, or probe for a subagent of a mission |
| task | payload |
