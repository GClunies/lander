# Brief

Lander has a simple architecture: Rex gives the tabs, each harness gives the agent, and Lander gives the board, the state, and the signals.

## Goal

Build Lander, a terminal program that executes software work with agents, and that follows each unit of work until it is live and checked in production.

| Word | Meaning |
|---|---|
| Lander | The product, and its TUI board. |
| agent | One harness in one Rex tab, that Lander starts on one Project, Issue, request, or PR. It executes one Issue or request, or many, for example a full Project. |
| request | The text of work with no Issue. Each Issue or request of an agent has its own PR and its own climb up the rungs. |
| subagent | A helper that the harness of an agent starts. A subagent has no Rex tab. |
| telemetry | The background process that polls GitHub and Linear, stores signals, and delivers them to agents. |
| rung | One environment of a Repo: dev, staging, or prod. |

Lander does these things:

- The board shows the repo view: each Repo, its Projects, its Issues, and the stage of each Issue or request. The user talks to any agent that can run the `lander` CLI, wherever it runs, for example in a Rex pane next to the board, and the Lander skill and the `lander` CLI connect that agent to Lander.
- The user plans an Issue or a Project in a chat of their own harness, with the plan mode or skill that they prefer. Lander starts no agent to plan.
- An agent executes one Issue or request, or a Project of Issues. A Project agent executes the ready Issues in parallel, in the way that its harness chooses, with one PR for each Issue. If the Issues have no dependencies, the agent helps the user define them first.
- Telemetry reads each signal of the software lifecycle: CI checks, bot reviews (for example Greptile, Claude, and Copilot), approvals, change requests, PR comments, merges, and deploys.
- An Issue or request is landed only after its PR passes CI, gets its approvals, merges, deploys, and passes QA on each rung of its Repo, and after each workflow run that its merge started passed.
- A review queue shows one PR of another person at a time.
- Lander works with three harnesses: Flywheel, Claude, and OpenAI.

## Non-goals

- Webhooks, and any hosted service. Lander runs on the Mac of the user and polls.
- Trackers other than GitHub and Linear. Lander has no Local Tracker.
- Windows and Linux. Lander needs macOS and Rex.
- An agent loop, tool calls, or a subagent runtime in Lander. The harness owns them.
- Self-review before the PR. The harness or the skill of the agent owns it.
- QA on a local rung.
- Board views other than the repo view.
- A chat inside the board. The agent of the user runs outside the board, wherever the user runs it, and uses the `lander` CLI.
- A review of a PR that the user or an agent opened.

## Done when

1. In a Repo with rungs, one real Issue goes from its first prompt to a QA pass on the last rung of that Repo, with any configured harness. Only signals move it, the user acts only at a gate, and the board shows each stage.
2. One Project with at least three Issues and one dependency runs in the Rex tab of one agent.
3. The review queue shows one PR, skips it on a key, and follows the priority rules.

## Decisions

### Stack

- TypeScript on Bun. `bun build --compile` makes one binary.
- OpenTUI with Solid draws the board. Pin the exact version of each OpenTUI package.

### Harnesses

- The order of the adapters is Flywheel, then Claude, then OpenAI.
- A spike records how each of the three harnesses does each operation. The contract freezes only after the user approves that record.
- The contract has five operations:

| Operation | Purpose |
|---|---|
| start | Open an interactive session in a Rex tab, with a folder, a first prompt, and an optional skill. |
| resume | Open a lost session again with its history. |
| deliver | Give a signal to a running session. |
| status | Report working, idle, or needs the user. |
| subagents | State if the harness has subagents with worktrees. |

- Use the Rex standard: OSC 7501 program status and the `program_status_changed` event for status, the OSC 7577 resume record for resume, and `com.superlogical.terminal.write` for deliver when a harness has no channel of its own.
- An adapter uses the Agent Client Protocol (ACP) for an operation only where `docs/harness-spike.md` shows that the ACP client and the tab share one chat. This is true for Flywheel only. The other adapters use the CLI of the harness and the Rex standard, as that record states. Flywheel speaks ACP version 1 with `flywheel --headless`.
- The spike tested ACP as the common channel of the three harnesses. Claude forks the session, and Codex refuses a second writer.
- Each adapter passes one shared contract test suite.

### State

- SQLite is the one source of state. Each fact from GitHub or Linear is a typed row, for example a `check_run` row.
- The tables are: `repo`, `rung`, `project`, `issue`, the blocked-by link of two Issues, `agent`, `work`, `pull_request` (role: change, fix, or promotion), `check_run`, `review`, `thread`, `comment`, `deployment`, `qa_run`, `evidence`, `signal`, and `delivery`.
- The stage belongs to the Issue or request. The stage is a pure function of the rows. No column stores a stage.
- The `signal` table has one row for each change that telemetry saw, with a unique source ID, so each poll is idempotent. The `delivery` table records which signal went to which agent.
- The user approves the schema before other Issues depend on it.

### Telemetry

- One background process polls GitHub and Linear.
- `lander` is the one command that starts Lander. The board starts telemetry if it does not run. Telemetry keeps running after the board closes.
- Only a signal moves an Issue or request to its next stage. An agent cannot mark an Issue or request merged, deployed, or landed.
- Telemetry delivers each signal to the agent as a fact, for example "check `test` failed on PR 12". It sends no stage prompt. The agent decides how to act.
- If an agent stops, the board shows it as lost contact, and the user can resume it.

### Rungs and QA

- The rungs are dev, staging, and prod. Each Repo declares its rungs. A Repo with no deploy target declares `rungs = []`, and the board marks its Issues and requests "no QA rungs".
- Each part of a rung is a typed strategy with a `kind`:

| Part | Meaning | Kinds |
|---|---|---|
| `live` | The proof that a commit is on the rung. | `branch`, `workflow`, `deployment`, `command` |
| `promote` | How a commit gets to the rung. | `none`, `pull_request`, `workflow`, `command` |
| `qa` | How to check the live change. | `skill`, `command`, `instructions` |

- A promotion PR has the role `promotion`. It gets the same CI, review, and merge tracking as a change PR. One promotion PR can carry many Issues and requests. If one is open for the rung, the agent joins it.
- A promotion to prod waits for the user. For the `pull_request` kind, the approval of the promotion PR on GitHub is that yes.
- QA is skill-driven. `skill` is the default `qa` kind. If a rung has no `qa` part, the subagent that runs QA loads the QA skill that the config names for the harness. If the config names none, that subagent gets a generic direction and decides how to check the change.
- Lander requires the result of QA, not a method: one QA report for the live commit, with evidence, that is, each command and its output. The agent gets the acceptance criteria of the Issue and the `qa` part of the rung. The harness chooses how to run the QA. Lander posts the evidence to the Issue.
- A QA failure opens a fix PR for the same Issue or request. After the fix merges, the climb starts again at the first rung.
- Lander works the same way in each Repo. The `.lander.toml` of a Repo states its rungs, for example: `develop` deploys to dev, and a PR from `develop` to `main` promotes to prod.

### Merge

- GitHub decides each merge. When CI passes and each review thread has an answer, Lander tells the agent that the PR is mergeable and what to do: ask the user, turn on auto-merge with `gh pr merge --auto`, or leave the merge to the user. Branch protection, auto-merge, and the merge queue of the repository decide the rest.
- A thread has an answer when the agent pushed a change, replied, or both. This applies to threads from people and from bots.
- A PR is mergeable only while GitHub says that it can merge with its base branch, or before GitHub gives its first verdict. When a PR conflicts with its base branch, its stage is `conflict`. When the Repo requires an up-to-date branch and the PR is behind its base branch, its stage is `behind`. Lander then tells the agent one time for each head commit to update the branch from the base branch. The agent updates it as the agent instructions of the Repo say, with a rebase when they say nothing, and pushes. Lander runs no git in the worktree of an agent.
- The merge gate is `ask` by default. When a change PR or a fix PR is mergeable, the agent asks the user in its tab whether it auto-merges, with three answers: this PR only, every PR of this Repo, or no. The agent records the answer with `lander merge answer`, and Lander keeps it in its database. No agent asks again about that PR. After the answer every PR of this Repo, no agent of that Repo asks again, also an agent that already runs. A yes runs `gh pr merge --auto`. A no leaves the merge to the user on GitHub. The board asks nothing.
- A `merge = "ask"` that the user sets in `config.toml`, or that the team sets in `.lander.toml`, wins over a stored yes for every PR of the Repo. Then the question offers only the answers "this PR only" and "no". To stop the questions for a Repo, the user answers every PR of this Repo, or sets `merge = "auto"` for it in `config.toml`. The config menu shows and clears a stored yes for every PR of a Repo.
- Thread replies on the PR of an agent post with no approval from the user.

### The end of an agent

- An agent runs until it ends, also after its work is done. Lander gives it one done fact for each Issue or request that is landed, or merged in a Repo with no QA rungs, after each workflow run that its merge started passed.
- At the done fact, the agent runs the after-merge steps of the agent instructions of the Repo, and does each step that is left and that it can do itself. Then it writes a closing report in its tab: `Done` and what landed. Right before it ends, it adds each thing that is still open as a follow-up of its Issue with `lander follow-up`. A request, or a PR that an agent took over, has no detail pane, so its closing report also names what is still open. Each turn that ends before done states what the work waits for and on whom.
- The gate `end_agent` is `ask` by default: the agent asks the user in its tab, and runs `lander end` with its report only after a yes. With `auto`, it runs `lander end` after the report.
- After the end and the turn of the agent, telemetry closes its tab, removes its worktree, and deletes its local branch. The rows of the work stay. The detail pane of the Issue shows its follow-ups, and the texts of the agent show the closing report.

### Writing in the name of the user

- The rule covers text that Lander posts to other people: PR titles and bodies, thread replies, review drafts, and Issue text.
- The text has a human tone and simple English. It gives a practical example only if the reader needs one. It helps the reader understand, decide, act, or agree.
- A `writing_skill` config key names the skill that an agent loads before it writes such text. The key can have a value for each harness. Lander ships a default.
- Lander stores each posted text in a `comment` row, and the board can show the last texts of each agent.

### Review queue

- The queue holds one PR at a time. The next PR loads after the user finishes or skips the current one.
- Each PR review starts with a fresh context. The spike tests two ways, a clear of the session and a new session in a new tab, and records the better one.
- The agent writes a draft review. With `post_review = "ask"`, the default, it shows the draft in its tab and asks the user there, and nothing posts to GitHub before the yes of the user. The board asks nothing. With `post_review = "auto"`, it posts the review when the draft is done.
- The queue leaves out each PR that the user or an agent opened.
- Config holds an ordered list of priority rules. A rule can match a title regex, a GitHub team, an author, or changed paths. A PR that matches no rule goes last, or stays out with `only_matching = true`.
- `enabled = false` turns the queue off.
- `lander review <PR>` starts a review agent for that PR in a new Rex tab at once. The tab of the queue stays open, and more than one such review can run at the same time. The filters of the queue do not apply to it.

### Board keys and setup

- The board has as few keys as possible, and each key is the natural key for its action.
- `enter` opens the selected Project or Issue in a detail pane on the board. `esc` closes the pane.
- The left and right keys close and open a group.
- `shift+enter` starts an agent for the selected Issue or Project.
- A Project start asks for a confirmation that states the count of Issues, because it starts much work.
- The agent runs the guided setup with the `lander-setup` skill, in stages: first what a new user needs to start, then the automations of the tracker that let the team see work move, then rungs, QA, gates, and the rest. Each stage offers the next, so the user can stop and come back.
- `lander guide` gives an agent what Lander is, its words, its commands, and the next setup step. The board shows a short hint while `config.toml` does not exist, and its help screen shows the next setup step.

### Configuration

- `~/.config/lander/config.toml` holds the choices of the user: the harness, the skills of each harness, the review queue rules, and the Repos.
- Each harness has its own skills in the config: the work skill, the QA skill, the review skill, and the writing skill.
- Lander lists the skills in `~/.agents/skills` and in `.agents/skills` of each Repo. These folders belong to no harness. Each adapter declares which of these folders its harness reads. If the harness does not read the folder of a configured skill, Lander shows the repair command. The user runs it.
- A config menu on the board changes each setting of `config.toml`. The user needs no editor.
- `.lander.toml` in each Repo holds its rungs and its merge mode. The team commits it.
- The Repo of Lander declares `rungs = []`.

### Hands-off operation

- An agent stops for three reasons: the harness asks, Lander asks, or the agent is lost. Lander shows the first, makes the second configurable, and recovers from the third.
- Each harness in the config has a `command`, for example `command = "claude --model fable --permission-mode auto"`. Lander adds only what the contract needs, for example the first prompt. It starts the command in the environment of the Repo, so `direnv` applies.
- The setup builds a `command` from the options that the user selects: the program, the model, the permission mode, and the effort level. Each adapter declares its options and their flags. Lander stores the command in the config and runs it as written. The user can also enter a command of their own.
- A gate is a stop that Lander adds. Each gate is `ask` or `auto`: `merge` (default `ask`; with `auto`, GitHub decides), `promote_prod` (default `ask`), `start_project` (default `ask`), `post_review` (default `ask`), `end_agent` (default `ask`), and `close_issue` (default `ask`). When an Issue is done, with or without QA rungs, the user confirms its close in the detail pane on the board or, with `close_issue = "auto"`, Lander closes it once if it is open.
- Gates have three layers in `config.toml`: `[gates]` is the default for each Repo, `[gates."<owner>/*"]` is for each Repo of one owner, and `[gates."<owner>/<repo>"]` is for one Repo. The most specific match wins, key by key. A Repo with no table uses the default.
- A Repo can set a gate to `ask` in its `.lander.toml`. That `ask` wins over an `auto` of the user. A Repo cannot set `auto`.
- When an agent reports `blocked`, Lander sends one notification with the agent, the reason that the harness gave, and the way to its tab. Config sets the channel and a quiet time. Lander knows only the reason that the harness reports.
- If an agent is lost, Lander resumes it one time by itself and delivers the signals that it missed. If the resume fails, the board shows lost contact. `auto_resume = false` turns this off.
- Only the user starts an agent, with a key on the board, or with `lander start` or `lander review`. Lander never starts an agent by itself.
- `lander doctor` checks what Lander can see: the command of each harness exists, `gh` and Linear are signed in, Rex runs, and each Repo has a `.lander.toml`. It reports each fault with the command that repairs it. It changes nothing.

## Constraints

- Lander never reads or changes the configuration of a harness: its permissions, its trust list, its sign-in, or its settings. Lander starts each harness with the exact command that the user configures. It adds no flag that the user did not select.
- Lander organizes and observes. The harness does the work. Lander states what the user prefers for each phase, and what done means. It never states how the harness must do the work.
- Let each harness and each model do its best work. If a harness has its own way to plan, to work in parallel, to review, or to check, Lander uses that way.
- Use Rex primitives and the built-in features of each harness. Do not build a harness feature in Lander.
- One Rex tab for each agent, and one for the board.
- Only the adapter of a harness imports that harness. `bun run check:boundaries` enforces this rule.
- The core, the board, and telemetry never branch on the name of a harness.
- No code parses free text to find state.
- Each poll is idempotent.
- `GLOSSARY.md` defines the words of the Goal table. Code and docs use them with one meaning.
- Each feature has tests. The stage function has property tests.
- Maximize elegance. Do not minimize churn. If the design is wrong, fix the design, however large the refactor. Do not patch around it.
- `docs/elegance.md` is the rubric of each architecture audit.
- `docs/product-intent` and `docs/architecture-intent` hold the rules of Lander, each with a stable ID. Read the relevant file before a change. A conflict with a rule is a bug.
- Each value has one source of truth. Add no status field and no second store.
- Parse data from GitHub, Linear, Rex, and a harness one time, at the boundary, into typed shapes. Be strict inside.
- The first prompt of each agent tells it to split the work into as many parallel parts as possible, for speed and for a small context in each part. Lander states no rule about when an agent uses subagents.
- Add no code for a state that only a test can create.
- A moved module leaves no re-export and no shim.
- The title of each PR and each commit has the form `<type>(<scope>): <subject>`. CI checks the title.
- After a change that the user can see on the board, drive the built binary in Rex, and put the pane output in the PR.
- The agent that builds an Issue loads the `pstack:poteto-mode` skill before it starts.
- Before the agent opens a PR, it runs the `deslop` skill on its change.
- Build an Issue only after each Issue that blocks it has merged. Open one PR for each Issue.
- Stop for the approval of the user on the PR of the spike, which freezes the harness contract, and on the PR of the data model, which freezes the schema.

## A PR I would reject

1. It keeps state in a file or a log, or it reads state out of text.
2. It stores a stage, or it lets an agent set a stage. Only a signal from GitHub or Linear moves an Issue or request.
3. It marks an Issue or request landed before QA passes on the last rung of its Repo.
4. It has code outside an adapter that knows which harness runs.
5. It builds a feature that the harness has, for example its own subagents.
6. It opens a Rex tab for a subagent.
7. It posts AI-slop in the name of the user, or it posts a review of the PR of another person before the yes of the user.
8. It reviews a PR that the user or an agent opened.
9. It adds code that no acceptance criterion of its Issue asks for.
10. It patches around a design fault.

## Checks

GClunies/lander

- `bun install --frozen-lockfile`
- `bun run lint`
- `bun run check:boundaries`
- `bun run check:architecture`
- `bun run test`
- `bun run test:tui`

## Skill

pstack:poteto-mode
