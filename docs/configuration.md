# Configuration

## The setup

`lander` is the one command that starts Lander. It opens the board, and when telemetry does not run, the board starts telemetry in the background.

Your agent writes `config.toml` with the `lander-setup` skill. Install the skill with `npx skills add GClunies/lander --skill lander-setup -g -a universal -y`, and ask your agent to set up Lander. When `config.toml` does not exist, the board shows `New here? Ask your agent to set up Lander.`

The skill runs the setup in three stages, and each stage ends with a working config:

1. Start: `agent.harness` and its command, one Repo in `[[repos]]` with its GitHub repositories or Linear teams, and a `.lander.toml` with `rungs = []` when the folder has none. Then the agent runs `lander doctor`.
2. The automations of GitHub Projects or of Linear that let the team see work move. They live in the tracker, not in `config.toml`.
3. Tune: the rungs and the QA of each Repo, the skills, the gates, the notifications, the review queue, and the theme of the board.

The agent asks one question at a time, with its recommended answer first. It keeps the comments and the order of the keys of `config.toml`, and it writes only the keys that you choose. After each change, it runs `lander doctor`. You can stop after any stage. To go on later, ask your agent to tune Lander.

`lander guide` and the help screen of the board show the next setup step, from `config.toml` and the `.lander.toml` of each Repo, until the config has it: the first Repo, and a QA skill for a rung with no QA method. `rungs = []` and a review queue with no rules are choices, so they are no step.

### Shared skill folders

A skill of a harness table can come from `~/.agents/skills` or from `.agents/skills` of a Repo. These folders belong to no harness. Each adapter declares which of these folders its harness reads:

| Harness | `~/.agents/skills` | `.agents/skills` of a Repo |
|---|---|---|
| `flywheel` | Reads it. | Does not read it. Flywheel reads `.flywheel/skills` of the Repo. |
| `claude` | Reads it only through a folder of its own, `~/.claude/skills` or `$CLAUDE_CONFIG_DIR/skills`, when that folder links to `~/.agents/skills`. | Does not read it. Claude reads `.claude/skills` of the Repo. |
| `openai` | Reads it. | Reads it. |

If the harness does not read the folder of a skill, `lander doctor` shows a fault with the command that makes a link to the skill in the folder of the harness. If the harness reads the folder only through a folder of its own, Lander cannot see that folder. Then `lander doctor` shows one note for the harness and the folder, with a command that shows the folder and a command that links it. A note does not change the exit code of `lander doctor`. Lander runs none of these commands, because they read or write a folder of a harness. If a skill of the harness table is `lander-writing` and no shared skill folder that the harness reads has it, `lander doctor` shows a fault with the command that installs it, and not a link.

## The files

Lander reads two TOML files when it starts:

- `~/.config/lander/config.toml` holds the choices of the user.
- `.lander.toml` in each Repo holds the rungs of the Repo, the branch prefix of its agents if it sets one, and the gates that the Repo sets to `"ask"`. The team commits this file.

Lander reads each file at start. The board reads `config.toml` and the `.lander.toml` of each Repo again every 15 seconds, and telemetry before each poll, when the text of one of them changed. A bad file stops Lander at start with one error. The error names the file, the key, and the correct form:

```text
/Users/me/.config/lander/config.toml: agent.harness must be one of "flywheel", "claude", "openai".
```

A bad text that the board or telemetry reads later keeps the config before it, and the board shows the error.

A table or a key that an older Lander used under another name is an error that names the new table or key, so you know what to change.

## config.toml

If the file does not exist, Lander starts with the defaults. This example sets each key:

```toml
# ~/.config/lander/config.toml
theme = "system"
release_check_minutes = 10

[agent]
harness = "flywheel"
auto_resume = true
branch_prefix = "octocat/"

[harness.flywheel]
command = "flywheel"
work_skill = "pstack:poteto-mode"
qa_skill = "qa"
review_skill = "pr-review"
writing_skill = "simple-english"

[harness.claude]
command = "claude --model fable --permission-mode auto"

[notifications]
channel = "macos"
quiet_time = "22:00-07:00"

[review_queue]
enabled = true
only_matching = true
rules = [
  { title = "^hotfix" },
  { team = "crexi/data-eng" },
  { author = "octocat" },
  { paths = ["models/**"] },
]

[[repos]]
path = "~/repos/data"
github = ["crexi/data"]
linear = ["DATA"]

[board]
columns = ["phase", "status", "blockers", "pr", "agent", "labels"]

[linear.status_names]
"Waiting for Code Review" = "In Review"
"Waiting for QA" = "QA"
```

| Key | Example | Default | Value |
|---|---|---|---|
| `agent.harness` | `harness = "claude"` | `"flywheel"` | The harness of each agent: `"flywheel"`, `"claude"`, or `"openai"`. |
| `agent.auto_resume` | `auto_resume = false` | `true` | With `true`, Lander resumes a lost agent one time by itself, and delivers the signals that it missed. While Lander can still resume the agent, its line shows `● working`. `false` turns this off, so a lost agent shows `✕ needs you`. |
| `agent.branch_prefix` | `branch_prefix = "octocat/"` | `"lander/"` | The start of the branch of each agent worktree, used as written: `"octocat/"` gives the branch `octocat/248` for the Issue #248, and `"octocat-"` gives `octocat-248`. The `branch_prefix` of the `.lander.toml` of a Repo wins for that Repo. A blank value is an error. When git refuses a branch name with the prefix, `lander doctor` shows a fault, and no agent starts. A change applies to each agent that starts after it, and an agent that started before it keeps its branch. |
| `harness.<name>.command` | `command = "claude --model fable --permission-mode auto"` | The program of the harness: `"flywheel"`, `"claude"`, or `"codex"` for `openai` | The command that starts the harness in the Rex tab of an agent. |
| `harness.<name>.work_skill` | `work_skill = "pstack:poteto-mode"` | No skill | The skill of an agent that executes an Issue or a request. |
| `harness.<name>.qa_skill` | `qa_skill = "qa"` | No skill | The QA skill that the first prompt states for a rung with no `qa` part. With no skill, the first prompt states no method for such a rung, and the agent chooses how to check the change. |
| `harness.<name>.review_skill` | `review_skill = "pr-review"` | No skill | The skill of a review agent. |
| `harness.<name>.writing_skill` | `writing_skill = "simple-english"` | `"lander-writing"`, the writing skill of Lander | The skill that the user prefers for each PR title, PR body, thread reply, and Issue text of an agent, and for the draft of a review agent. The first prompt names it. For `"lander-writing"`, the first prompt also gives the command that installs it. |
| `notifications.channel` | `channel = "none"` | `"macos"` | Where Lander sends a notification when an agent starts to need you: for a question, a permission, a sign-in, an agent that is stuck, or lost contact. `"macos"` is a native macOS notification of Rex, with the Rex icon: telemetry sends it over its socket, `telemetry.sock`, to the open board, and the board shows it from its Rex tab. When the title and the text have more than 4,000 bytes, the text arrives cut, with `…` at its end. It needs an open board and the terminal notifications of Rex turned on. With no board open, Lander sends no notification and writes one line to `telemetry.log`. `"none"` sends no notification. |
| `notifications.quiet_time` | `quiet_time = "22:00-07:00"` | No quiet time | The time of day when Lander sends no notification, as `"HH:MM-HH:MM"` on the clock of the Mac. The quiet time can go past midnight. |
| `review_queue.enabled` | `enabled = false` | `true` | `false` turns off the review queue. `lander review` works also with `false`. |
| `review_queue.only_matching` | `only_matching = true` | `false` | `true` keeps out each PR that matches no rule. |
| `review_queue.rules` | `rules = [{ title = "^fix" }]` | `[]` | The rules of the review queue, in order. |
| `repos` | `repos = [{ path = "~/repos/data" }]` | `[]` | The Repos of the user. |
| `repos.path` | `path = "~/repos/data"` | None. The key is necessary. | The folder of the Repo. It is an absolute path, or a path that starts with `~/`. The name of the folder is the name of the Repo on the board, so each Repo has a different folder name. |
| `repos.github` | `github = ["crexi/data"]` | `[]` | The GitHub repositories whose Issues belong to the Repo, each as `"owner/name"`. |
| `repos.linear` | `linear = ["DATA"]` | `[]` | The Linear teams whose Issues belong to the Repo, each by its team key. |
| `board.columns` | `columns = ["phase", "status", "labels"]` | `["phase", "status", "estimate", "blockers", "pr", "agent", "updated"]` | The columns of the board after the ID and the title, from left to right: `"phase"`, `"status"`, `"estimate"`, `"blockers"`, `"pr"`, `"agent"`, `"updated"`, `"assignees"`, and `"labels"`, each at most one time. The ID and the title always show, and an empty list shows only them. A column with no value in the list, or with no room on a narrow board, does not show. Press `c` on the board to show, hide, and move the columns. Each change there is saved at once in this key. |
| `linear.status_names` | `"Waiting for QA" = "QA"` | No short names | A table with a short name for each long status of Linear: the key is the name of the status in Linear, and the value is its short name. Write the name of the status as Linear does, also in upper case and lower case. It is one table for every Linear team. A status that is not in the table keeps its name. Only the list of the board shows the short name. The preview, the detail pane, and `lander status` show the name of Linear, and the filter `/` finds an Issue by both names. Lander never sends a short name to Linear. The status of a GitHub Issue takes no short name. |
| `theme` | `theme = "system"` | `"lander"` | The colors of the board. `"lander"` is the built-in dark theme of Lander. `"system"` takes the colors of the terminal theme: the background and the text color of the terminal, and the other colors from its ANSI colors, each made readable with a contrast of at least 4.5:1. The board follows each change of the terminal theme with no restart. A terminal that does not report its colors gets the built-in theme. The key goes above the first table of the file. |
| `release_check_minutes` | `release_check_minutes = 10` | `5` | The minutes between two reads of the latest release of Lander, a whole number of 1 or more. When a newer release exists, the header of the board shows its version and the number of its merged PRs, and `lander doctor` prints a note. Press `u` on the board or run `lander upgrade` to install it. Telemetry reads the release with no sign-in, and it uses each change of the key from its next wait, with no restart. A source build reads no release. The key goes above the first table of the file. |

Telemetry reads the Issues of each GitHub repository and each Linear team of a Repo. A GitHub repository or a Linear team belongs to one Repo. Telemetry uses the sign-in of the `gh` CLI for GitHub, and the sign-in of the `linear` CLI for Linear.

### The command of a harness

Lander starts each harness with its command, as you wrote it. Lander adds only what the harness contract needs, for example the first prompt of an agent. It adds no permission flag. It never reads or changes the configuration of a harness: its permissions, its trust list, its sign-in, or its settings. To choose a model or a permission mode, put the flag in the command.

### A question of a Codex agent

The board shows a question of a Codex agent as `? needs you` only when Codex asks with its blocking question tool. Two settings give the agent that tool:

1. The Codex feature `default_mode_request_user_input` is on. Set it in `~/.codex/config.toml`, then restart the shared background server of Codex with `codex app-server daemon restart`:

   ```toml
   [features]
   default_mode_request_user_input = true
   ```

2. The model of the agent has the blocking question tool, for example `gpt-5.5`:

   ```toml
   [harness.openai]
   command = "codex -m gpt-5.5"
   ```

With the feature on, each start of Codex shows a warning that a feature under development is on. In Codex 0.179.0, a gpt-6 model, for example `gpt-6-luna`, asks with an asynchronous question tool. Its turn goes on while it waits for your answer, so the board shows the agent as `● working`. Without the feature, the agent asks its question in the text of its turn and ends its turn, so the board shows the agent as `■ needs you`, stuck, while its line waits on the agent.

### Skills

Each harness has its own table of skills: `[harness.flywheel]`, `[harness.claude]`, and `[harness.openai]`. A skill key with no value gives the built-in behavior of the harness. For `writing_skill`, no value gives `lander-writing`, the writing skill of Lander. Install it with `npx skills add GClunies/lander --skill lander-writing -g -a universal -y`. To give a skill key no value, leave out the key, or set it to `""`.

A rule of the review queue has one key:

| Key | Example | The rule matches a PR that |
|---|---|---|
| `title` | `{ title = "^fix" }` | has a title that matches the regular expression. |
| `team` | `{ team = "crexi/data-eng" }` | asks the GitHub team for a review. |
| `author` | `{ author = "octocat" }` | has this GitHub login as its author. |
| `paths` | `{ paths = ["models/**"] }` | changes a path that matches one of the globs. |

The review queue holds each open PR of the GitHub repositories of your Repos that asks you for a review, and each one that matches a rule and that you did not review. It leaves out each PR that you or an agent opened. The order of the rules gives the order of the queue, and in one rule the oldest PR goes first. A PR that matches no rule goes last. With `only_matching = true`, a PR that matches no rule stays out, also when it asks you for a review.

A review that you start by hand with `lander review` gets no rule and no filter of the queue.

## Gates

Each [gate](../GLOSSARY.md) below is `"ask"` or `"auto"`. With `"ask"`, the step waits for the yes of the user. With `"auto"`, the step goes on. The table says where you give each yes. For `merge`, `post_review`, and `end_agent`, the agent asks you in its tab, and its line on the board shows that the agent needs you.

| Gate | Default | With `"ask"`, Lander or the agent waits for the yes of the user before it |
|---|---|---|
| `merge` | `"ask"` | turns on auto-merge for a PR. When Lander tells the agent that its PR is mergeable, the fact also tells it what to do. With `"ask"`, the agent asks you in its tab, and you answer this PR only, every PR of this Repo, or no. See [Merge answers](#merge-answers). After a yes, the agent runs `gh pr merge --auto`. After a no, you merge the PR on GitHub. A promotion PR asks no merge question: `promote_prod` gives the yes of a promotion to prod, and a promotion to another rung needs no yes. With `"auto"`, the agent turns on auto-merge as soon as Lander tells it that the PR is mergeable, and GitHub decides the merge. |
| `promote_prod` | `"ask"` | promotes a commit to prod. For the `pull_request` kind, an approval of the promotion PR on GitHub is the yes. For the `workflow` and `command` kinds, press `y` on the board. |
| `start_project` | `"ask"` | starts an agent for a Project. Press `y` at the question of the board or of `lander start`. |
| `post_review` | `"ask"` | posts a review of the PR of another person. The review agent shows its draft in its tab and asks you there. Ask it for changes, or say yes, and it posts the review one time. With `"auto"`, it posts the review when the draft is done. A review keeps the gate that it had at its start. |
| `end_agent` | `"ask"` | ends an agent whose work is done. At the done fact, the agent runs the after-merge steps of the agent instructions of the Repo, writes its closing report in its tab, and asks you there, with the name of each thing that is still open. You can go on in the chat first, for example to ask for one more step. After a yes, it adds what is still open as follow-ups of its Issue, and runs `lander end` with the report. With `"auto"`, it does both right after the report. Then Lander closes its tab, removes its worktree, and deletes its local branch. An agent keeps the gate that it had at its start. |
| `close_issue` | `"ask"` | closes a done Issue. In the detail pane on the board, choose `Close the Issue` under `Lifecycle` and confirm once. You can do this even after the agent ends. With `"auto"`, Lander closes an open Issue once when it is done, with or without QA rungs. If you reopen it, Lander leaves it open. |

`config.toml` sets the gates in three layers:

- `[gates]` sets the gates of each Repo.
- `[gates."<owner>/*"]` sets the gates of each Repo of one owner.
- `[gates."<owner>/<repo>"]` sets the gates of one Repo.

For each gate, the most specific table that sets the gate wins. A Repo with no table of its own uses the table of its owner, then `[gates]`. A gate that no table sets has its default. Lander matches the names of owners and Repos in any case, as GitHub does.

Lander matches the tables to the GitHub repositories in the `github` list of a Repo. If the list names more than one, the gates `merge`, `promote_prod`, `start_project`, `end_agent`, and `close_issue` are `"ask"` when the tables of one of them give `"ask"`. A review uses the gate `post_review` of the GitHub repository of its PR. A Repo with no GitHub repository uses `[gates]`.

This example gives the Repos of work more stops than personal Repos:

```toml
# Work gates and personal gates
[gates]
merge = "auto"
promote_prod = "auto"
start_project = "auto"
end_agent = "auto"
close_issue = "auto"

[gates."crexi/*"]
merge = "ask"
promote_prod = "ask"
start_project = "ask"
post_review = "ask"
end_agent = "ask"
close_issue = "ask"

[gates."crexi/data"]
merge = "auto"
```

| Repo | `merge` | `promote_prod` | `start_project` | `post_review` | `end_agent` | `close_issue` |
|---|---|---|---|---|---|---|
| `octocat/dotfiles`, a personal Repo | `"auto"` | `"auto"` | `"auto"` | `"ask"` | `"auto"` | `"auto"` |
| `crexi/web`, a Repo of work | `"ask"` | `"ask"` | `"ask"` | `"ask"` | `"ask"` | `"ask"` |
| `crexi/data`, a Repo of work with a merge queue | `"auto"` | `"ask"` | `"ask"` | `"ask"` | `"ask"` | `"ask"` |

The `.lander.toml` of a Repo can also set a gate to `"ask"`. That `"ask"` wins over each table of `config.toml`. See the next section.

### Merge answers

With the merge gate `"ask"`, the agent asks you one merge question for each PR, with three answers:

- **This PR only**: the agent turns on auto-merge for this PR with `gh pr merge --auto`.
- **Every PR of this Repo**: the agent turns on auto-merge for this PR, and no agent of this Repo asks again, also an agent that already runs.
- **No**: you merge the PR on GitHub. The agent asks nothing more about this PR. Your merge still moves the Issue to merged.

The agent records your answer with `lander merge answer <PR URL> pr|repo|no`. Lander keeps each answer in its database, so it stays after a restart of the board and of telemetry. After a new commit on the PR, no agent asks again. Lander does not write the answer to `config.toml`.

Lander decides what the mergeable fact of a PR tells the agent, in this order:

1. A promotion PR: turn on auto-merge.
2. An answer for this PR: turn on auto-merge after a yes, and leave the merge to you after a no. This answer wins also over `merge = "auto"`.
3. `merge = "auto"`: turn on auto-merge.
4. `merge = "ask"` in a table of `config.toml` or in `.lander.toml`: ask with two answers, this PR only and no. Lander ignores a stored yes for every PR of this Repo, because your setting wins over an answer in a tab.
5. The default `"ask"`, with a stored yes for every PR of this Repo: turn on auto-merge.
6. Else: ask with the three answers.

The config menu (`,` on the board) shows each stored yes for every PR of a Repo as the row `merge answer of <Repo>`, and `clear` on it makes the agents of the Repo ask again. When `config.toml` or `.lander.toml` sets the merge gate of the Repo, the row shows that Lander ignores the yes, and that setting decides. `lander doctor` lists each one.

## .lander.toml

This example is the Crexi data repo:

```toml
# .lander.toml
branch_prefix = "feature/"

[[rungs]]
name = "dev"
live = [
  { kind = "branch", branch = "develop" },
  { kind = "workflow", workflow = "deploy.yml", branch = "develop" },
]
promote = { kind = "none" }

[[rungs]]
name = "prod"
live = [
  { kind = "branch", branch = "main" },
  { kind = "workflow", workflow = "deploy.yml", branch = "main" },
]
promote = { kind = "pull_request", from = "develop", to = "main" }
```

The merge of a PR to `develop` puts the commit on dev. Dev is live when `develop` contains the commit, and the newest passed run of the deploy workflow on `develop` contains it. Then the agent opens a promotion PR from `develop` to `main`, or the open one carries the commit. The merge of the promotion PR puts the commit on prod. The two rungs have no `qa` part, so each rung uses the `skill` kind, and the first prompt states the `qa_skill` of the harness for each rung. Each agent of the Repo works on a branch that starts with `feature/`, for example `feature/248`.

| Key | Example | Default | Value |
|---|---|---|---|
| `rungs` | `rungs = []` | None. The key is necessary. | The rungs of the Repo, in the order of the climb. A Repo with no deploy target declares `rungs = []`. |
| `rungs.name` | `name = "dev"` | None. The key is necessary. | `"dev"`, `"staging"`, or `"prod"`. The rungs go in this order, and each name is used one time. |
| `rungs.live` | `live = [{ kind = "branch", branch = "main" }]` | None. The key is necessary. | One or more `live` strategies. The commit is live on the rung when all of them hold. |
| `rungs.promote` | `promote = { kind = "none" }` | None. The key is necessary. | One `promote` strategy. |
| `rungs.qa` | `qa = { kind = "skill", skill = "qa" }` | `{ kind = "skill" }` | One `qa` strategy. |
| `rungs.qa_check` | `qa_check = "./scripts/check-staging.sh"` | No value | A command that checks the live deploy after a QA pass on the rung. Telemetry runs it after the QA report of the agent passes, in the folder of the Repo, with the merge commit as its last argument. The rung passes only when the command exits with 0. Another exit code, a run of more than 60 seconds, or a shell that cannot start is a QA failure. With no value, the QA report decides alone. |
| `rungs.status` | `status = "In QA (staging)"` | No value | The name of a status of the Tracker. When the merge commit of an Issue is live on the rung, Lander sets the status on the Issue one time: the workflow state of the Linear team with this name, or the option of the Status field with this name in each open GitHub Project of the Issue that has it. When a person changed the status in the Tracker after the last read of Lander, Lander skips the write and keeps the status of the person. With no value, Lander writes nothing to the Issue. The README tells which automations of Linear and GitHub Projects to turn on with it. |
| `branch_prefix` | `branch_prefix = "feature/"` | No value | The start of the branch of each agent worktree of this Repo, used as written. It wins over `agent.branch_prefix` of `config.toml`. With no value, the Repo uses `agent.branch_prefix`. A blank value is an error. The key goes above the first table of the file. |
| `merge`, `promote_prod`, `start_project`, `post_review`, `end_agent`, `close_issue` | `merge = "ask"` | No value | `"ask"` makes the gate of this Repo wait for the yes of the user, whatever `config.toml` sets. A Repo cannot set a gate to `"auto"`. Only `config.toml` can do that. With `merge = "ask"`, the merge question offers only the answers "this PR only" and "no", and Lander ignores a stored yes for every PR of this Repo. |

### Strategies

A strategy is a table with a `kind` key and the keys of that kind.

| Part | Example | Meaning |
|---|---|---|
| `live` | `{ kind = "branch", branch = "develop" }` | Live when the branch contains the commit. |
| `live` | `{ kind = "workflow", workflow = "deploy.yml", branch = "develop" }` | Live when the newest run of the workflow on the branch that passed contains the commit. |
| `live` | `{ kind = "deployment", environment = "production" }` | Live when the newest GitHub deployment to the environment that succeeded contains the commit. |
| `live` | `{ kind = "command", command = "./scripts/is-live.sh" }` | Live when the command exits with 0. Lander runs it in the folder of the Repo, with the commit as its last argument. A command that runs for more than 60 seconds does not hold. |
| `promote` | `{ kind = "none" }` | No promotion. The commit gets to the rung with the merge of its PR, or in another way that Lander does not see. |
| `promote` | `{ kind = "pull_request", from = "develop", to = "main" }` | The agent opens a promotion PR from the branch `from` to the branch `to`. An open promotion PR carries each new commit of `from`, so the agent opens no second one. |
| `promote` | `{ kind = "workflow", workflow = "promote.yml" }` | The agent starts the workflow. |
| `promote` | `{ kind = "command", command = "./scripts/promote.sh" }` | The agent runs the command. |
| `qa` | `{ kind = "skill", skill = "qa" }` | The team prefers the skill for QA. With no `skill` key, the team prefers the QA skill of the harness. If the config names no QA skill, the first prompt states no method, and the agent chooses how to check the change. |
| `qa` | `{ kind = "command", command = "./scripts/qa.sh" }` | The team prefers the command for QA. |
| `qa` | `{ kind = "instructions", file = "docs/qa.md" }` | The team prefers the instructions in the file of the Repo for QA. |

Lander does no promotion itself. The first prompt of each agent states the promotion that the team prefers for each rung whose kind is not `none`. Telemetry tells the agent when a commit can go to a rung, and the agent does the promotion. Telemetry follows each promotion PR as it follows a change PR, and links it to each Issue or request whose merge commit it carries.

While a merge commit waits for a rung, telemetry tells the agent every 30 minutes that the commit is not live there yet. The wait starts at the merge for the first rung, and at the QA pass on the rung before it for each other rung. A promotion that waits for the yes of the user waits from the yes, when the yes comes later. The agent checks why, for example with `gh run list`, and tells the user only when something looks wrong. No key sets the 30 minutes.

### QA

Lander requires the result of QA, not a method. The first prompt states the QA that the team prefers on each rung, from its `qa` part. The harness chooses how to run the QA. QA passes when the live change meets each acceptance criterion of its Issue on the rung, with no failure and no warning.

When the merge commit is live on a rung, the agent reports the result:

```sh
lander qa report <issue> <rung> pass|fail < evidence.jsonl
```

`<issue>` is the key or the URL of the Issue. Put a key in quotes, for example `'#14'`, because `#` starts a comment in the shell. The evidence comes on stdin. Each line is one JSON object with a command that the QA ran and its output:

```json
{"command": "curl -fsS https://dev.example.com/health", "output": "ok"}
```

Lander writes one `qa_run` row for the merge commit that is live on the rung, and one `evidence` row for each line. It refuses a report with no evidence. It also refuses a report for a rung where the merge commit is not live, or where it has a report already. The agent posts the evidence to the Issue with the writing skill.

A rung with a `qa_check` does not take the word of the agent alone. After a QA pass, telemetry runs the command one time in the folder of the Repo, with the merge commit as its last argument, and the board shows `QA check` while it waits for the run. The command comes from the `.lander.toml` when the agent reports, never from the evidence. Exit code 0 passes the rung. Another exit code, a run of more than 60 seconds, or a shell that cannot start is a QA failure, and the agent opens a fix PR. A QA failure in the report stays a failure, whatever the check gives.

After a QA pass, the merge commit climbs to the next rung. After a QA pass on the last rung, and after each workflow run that the merge started passed, the Issue or request is landed. After a QA failure, the agent opens a fix PR for the same Issue. The merge commit of the fix climbs again from the first rung.

The [`close_issue` gate](#gates) applies when the Issue is done. With QA rungs, that means landed. With `rungs = []`, it means the PR merged and each workflow run that the merge started passed. By default, you close the Issue on the board. With `close_issue = "auto"`, Lander closes it for you. If your Tracker closes Issues at merge, [change its merge settings](../README.md#who-closes-an-issue) to keep them open until then.

## Add a kind

A kind is one module in `src/core/config/kinds/<part>/`. Lander loads each module in that folder. No other code changes.

```ts
import { text } from "../../field.ts";
import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface LiveKinds {
    /** Live when the tag contains the commit. */
    tag: { tag: string };
  }
}

export default defineKind("live", "tag", { tag: text('a tag name, for example "prod"') }, { holds: ({ tag }, commit, facts) => facts.contains(tag, commit) });
```

The module adds its kind to the interface of its part: `LiveKinds`, `PromoteKinds`, or `QaKinds`. Then `defineKind` gives the check of each key, and what the kind does:

- A `live` kind gives `holds`. It tells whether the commit is on the rung. It reads GitHub and the Repo through `facts`.
- A `promote` kind gives `preference`, the promotion that the team prefers, for the first prompt. With no promotion, it gives `undefined`. A kind whose promotion is a PR also gives `pullRequests`, the open PRs that promote to the rung.
- A `qa` kind gives `preference`, the QA that the team prefers, for the first prompt. It also gets the `qa_skill` of the harness. With no method, it gives `undefined`, and the agent chooses how to check the change.
