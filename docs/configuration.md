# Configuration

## The setup

`lander` is the one command that starts Lander. It opens the board, and when telemetry does not run, the board starts telemetry in the background.

After the install, use the setup to write `config.toml`. Run `lander` in a Rex tab, press `tab` to go to the chat box, type `/lander-setup`, and press `enter`. When `config.toml` does not exist, the chat box names `/lander-setup`.

The setup asks one question at a time, in the order of `skills/lander-setup/SKILL.md`. The chat box shows the place of the question, for example `3 of 24`. Most questions are a list:

- The options of a key with fixed values come from the definition of the key, for example the harnesses and the gates.
- The GitHub repositories of a Repo come from the git remotes of its folder.
- The Linear teams of a Repo come from the sign-in of the `linear` CLI. The setup asks for them only when you say that the Repo uses Linear.
- The labels for `auto_start_label` come from the GitHub repositories of your Repos. The setup asks for `max_auto_missions` only when you select a label.
- The skills come from `~/.agents/skills` and from `.agents/skills` of each Repo.

Only three questions take text: the folder of a Repo, the rules of the review queue, and "a command of my own". The setup checks the text while you type, with the check of the loader. `enter` takes only a text that passes. In the folder question, `tab` completes the path.

| Key | In the setup |
|---|---|
| `j` `k` | Move in the list. |
| `enter` | Select the option. In a text question, save the text, or keep the current value when the text is empty. |
| `←` | Go back to the question before. |
| `esc` | Stop the setup. Lander writes nothing. |
| `y` | After the last question, write `config.toml`. |

After the last question, the setup shows each change as `key: old value -> new value`. With `y`, Lander writes `config.toml` one time. The file keeps its comments and the order of its keys. The board and telemetry use the new values with no restart, and the setup runs the checks of `lander doctor`.

The setup calls no harness. It does not read or change the configuration of a harness, and it does not change `.lander.toml`. A folder with no `.lander.toml` fails the folder question, and the setup names the file.

### The command of a harness

The setup builds the command of a harness from options. Each adapter declares its options and their flags:

| Harness | Command of a mission | Chat command |
|---|---|---|
| `flywheel` | No option. The TUI of Flywheel has no flag for the model or the permissions. | `--model`: `powerful`, `mid`, `cheap`. `--effort`: `low` to `max`. |
| `claude` | `--model`, `--permission-mode`, `--effort` | The same options. |
| `openai` | `--model`, `--sandbox`. Codex has no flag for the effort. | The same options. |

The first option of each list is "the default of the harness", which adds no flag. The setup adds no flag that you did not select. To use other flags or variables, select "a command of my own" and type the command.

### Shared skill folders

The setup lists the skills of `~/.agents/skills` and of `.agents/skills` of each Repo. These folders belong to no harness. Each adapter declares which of these folders its harness reads:

| Harness | `~/.agents/skills` | `.agents/skills` of a Repo |
|---|---|---|
| `flywheel` | Reads it. | Does not read it. Flywheel reads `.flywheel/skills` of the Repo. |
| `claude` | Reads it only through a folder of its own, `~/.claude/skills` or `$CLAUDE_CONFIG_DIR/skills`, when that folder links to `~/.agents/skills`. | Does not read it. Claude reads `.claude/skills` of the Repo. |
| `openai` | Reads it. | Reads it. |

If the harness does not read the folder of a skill, the setup and `lander doctor` show a fault with the command that makes a link to the skill in the folder of the harness. If the harness reads the folder only through a folder of its own, Lander cannot see that folder. Then the setup and `lander doctor` show one note for the harness and the folder, with a command that shows the folder and a command that links it. A note does not change the exit code of `lander doctor`. Lander runs none of these commands, because they read or write a folder of a harness.

## The files

Lander reads two TOML files when it starts:

- `~/.config/lander/config.toml` holds the choices of the user.
- `.lander.toml` in each Repo holds the rungs of the Repo, and the gates that the Repo sets to `"ask"`. The team commits this file.

Lander reads each file one time, at start. Telemetry reads `config.toml` again before each poll when its text changed. A bad file stops Lander at start with one error. The error names the file, the key, and the correct form:

```text
/Users/me/.config/lander/config.toml: chat.height_percent must be an integer from 10 to 90.
```

## config.toml

If the file does not exist, Lander starts with the defaults. This example sets each key:

```toml
# ~/.config/lander/config.toml
[mission]
harness = "flywheel"
auto_resume = true
auto_start_label = "lander"
max_auto_missions = 3

[chat]
harness = "claude"
command = "claude --model haiku --permission-mode plan"
height_percent = 40

[harness.flywheel]
command = "flywheel"
plan_skill = "grilling"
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
```

| Key | Example | Default | Value |
|---|---|---|---|
| `mission.harness` | `harness = "claude"` | `"flywheel"` | The harness of each mission: `"flywheel"`, `"claude"`, or `"openai"`. |
| `mission.auto_resume` | `auto_resume = false` | `true` | With `true`, Lander resumes a lost mission one time by itself, and delivers the signals that it missed. `false` turns this off. |
| `mission.auto_start_label` | `auto_start_label = "lander"` | No value | The label that starts an auto mission for an Issue. With no value, no mission starts by itself. |
| `mission.max_auto_missions` | `max_auto_missions = 3` | No value | The most auto missions that run at one time. It is an integer from 1 to 100. It counts only auto missions. If `auto_start_label` has a value, this key is necessary. |
| `chat.harness` | `harness = "claude"` | The value of `mission.harness` | The harness that answers the board chat. |
| `chat.command` | `command = "claude --model haiku --permission-mode plan"` | The program of the chat harness, for example `"claude"` | The command that answers the board chat. |
| `chat.height_percent` | `height_percent = 40` | `30` | The default height of the chat box, as a percent of the board height. It is an integer from 10 to 90. |
| `harness.<name>.command` | `command = "claude --model fable --permission-mode auto"` | The program of the harness: `"flywheel"`, `"claude"`, or `"codex"` for `openai` | The command that starts the harness in the Rex tab of a mission. |
| `harness.<name>.plan_skill` | `plan_skill = "grilling"` | No skill | The skill of a plan mission. With no skill, the harness plans in its own way. |
| `harness.<name>.work_skill` | `work_skill = "pstack:poteto-mode"` | No skill | The skill of a mission that executes a payload. |
| `harness.<name>.qa_skill` | `qa_skill = "qa"` | No skill | The QA skill that the first prompt states for a rung with no `qa` part. With no skill, the first prompt states no method for such a rung, and the mission chooses how to check the change. |
| `harness.<name>.review_skill` | `review_skill = "pr-review"` | No skill | The skill of a review mission. |
| `harness.<name>.writing_skill` | `writing_skill = "simple-english"` | The writing skill of Lander, `skills/lander-writing/SKILL.md` | The skill that the user prefers for each PR title, PR body, thread reply, and Issue text of a mission. The first prompt names it. With no value, the first prompt gives the writing skill of Lander at its end. |
| `notifications.channel` | `channel = "none"` | `"macos"` | Where Lander sends a notification when a mission reports `blocked`. `"macos"` is the Notification Center of macOS. `"none"` sends no notification. |
| `notifications.quiet_time` | `quiet_time = "22:00-07:00"` | No quiet time | The time of day when Lander sends no notification, as `"HH:MM-HH:MM"` on the clock of the Mac. The quiet time can go past midnight. |
| `review_queue.enabled` | `enabled = false` | `true` | `false` turns off the review queue. `/review` works also with `false`. |
| `review_queue.only_matching` | `only_matching = true` | `false` | `true` keeps out each PR that matches no rule. |
| `review_queue.rules` | `rules = [{ title = "^fix" }]` | `[]` | The rules of the review queue, in order. |
| `repos` | `repos = [{ path = "~/repos/data" }]` | `[]` | The Repos of the user. |
| `repos.path` | `path = "~/repos/data"` | None. The key is necessary. | The folder of the Repo. It is an absolute path, or a path that starts with `~/`. The name of the folder is the name of the Repo on the board, so each Repo has a different folder name. |
| `repos.github` | `github = ["crexi/data"]` | `[]` | The GitHub repositories whose Issues belong to the Repo, each as `"owner/name"`. |
| `repos.linear` | `linear = ["DATA"]` | `[]` | The Linear teams whose Issues belong to the Repo, each by its team key. |

Telemetry reads the Issues of each GitHub repository and each Linear team of a Repo. A GitHub repository or a Linear team belongs to one Repo. Telemetry uses the sign-in of the `gh` CLI for GitHub, and the sign-in of the `linear` CLI for Linear.

### The command of a harness

Lander starts each harness with its command, as you wrote it. Lander adds only what the harness contract needs, for example the first prompt of a mission. It adds no permission flag. It never reads or changes the configuration of a harness: its permissions, its trust list, its sign-in, or its settings. To choose a model or a permission mode, put the flag in the command.

The chat has its own command, because the chat only answers questions. Make the chat command read-only, for example with `--permission-mode plan` for Claude. If `config.toml` has no `chat.command`, the chat uses the program of its harness with no flag. It does not use the command of `[harness.<name>]`. The chat runs its command in the folder of the Repo of the selected line on the board.

### Auto missions

A manual mission is a mission that you start, with a key on the board or with `lander mission start`. Lander always starts a manual mission, and no limit counts it.

An auto mission is a mission that Lander starts by itself, for an Issue with the label of `auto_start_label`. Lander starts it when no Issue blocks the Issue, and when fewer than `max_auto_missions` auto missions run. If `auto_start_label` has a value and `max_auto_missions` has none, Lander does not start:

```text
/Users/me/.config/lander/config.toml: mission.max_auto_missions must be an integer from 1 to 100, because mission.auto_start_label has a value.
```

### Skills

Each harness has its own table of skills: `[harness.flywheel]`, `[harness.claude]`, and `[harness.openai]`. A skill key with no value gives the built-in behavior of the harness. For `writing_skill`, no value gives the writing skill of Lander. To give a skill key no value, leave out the key, or set it to `""`.

A rule of the review queue has one key:

| Key | Example | The rule matches a PR that |
|---|---|---|
| `title` | `{ title = "^fix" }` | has a title that matches the regular expression. |
| `team` | `{ team = "crexi/data-eng" }` | asks the GitHub team for a review. |
| `author` | `{ author = "octocat" }` | has this GitHub login as its author. |
| `paths` | `{ paths = ["models/**"] }` | changes a path that matches one of the globs. |

The review queue holds each open PR of the GitHub repositories of your Repos that asks you for a review, and each one that matches a rule and that you did not review. It leaves out each PR that you or a mission opened. The order of the rules gives the order of the queue, and in one rule the oldest PR goes first. A PR that matches no rule goes last. With `only_matching = true`, a PR that matches no rule stays out, also when it asks you for a review.

A review that you start by hand with `/review` gets no rule and no filter of the queue.

## Gates

Each [gate](../GLOSSARY.md) below is `"ask"` or `"auto"`. With `"ask"`, Lander waits for the yes of the user on the board. With `"auto"`, Lander goes on.

| Gate | Default | With `"ask"`, Lander waits for the yes of the user before it |
|---|---|---|
| `merge` | `"auto"` | merges a PR. With `"auto"`, GitHub decides the merge. |
| `promote_prod` | `"ask"` | promotes a commit to prod. For the `pull_request` kind, an approval of the promotion PR on GitHub is the yes. For the `workflow` and `command` kinds, press `y` on the board. |
| `start_project` | `"ask"` | starts a mission for a Project. |
| `post_review` | `"ask"` | posts a review of the PR of another person. |

`config.toml` sets the gates in three layers:

- `[gates]` sets the gates of each Repo.
- `[gates."<owner>/*"]` sets the gates of each Repo of one owner.
- `[gates."<owner>/<repo>"]` sets the gates of one Repo.

For each gate, the most specific table that sets the gate wins. A Repo with no table of its own uses the table of its owner, then `[gates]`. A gate that no table sets has its default. Lander matches the names of owners and Repos in any case, as GitHub does.

Lander matches the tables to the GitHub repositories in the `github` list of a Repo. If the list names more than one, a gate is `"ask"` when the tables of one of them give `"ask"`. A Repo with no GitHub repository uses `[gates]`.

This example gives the Repos of work more stops than personal Repos:

```toml
# Work gates and personal gates
[gates]
promote_prod = "auto"
start_project = "auto"

[gates."crexi/*"]
merge = "ask"
promote_prod = "ask"
start_project = "ask"
post_review = "ask"

[gates."crexi/data"]
merge = "auto"
```

| Repo | `merge` | `promote_prod` | `start_project` | `post_review` |
|---|---|---|---|---|
| `octocat/dotfiles`, a personal Repo | `"auto"` | `"auto"` | `"auto"` | `"ask"` |
| `crexi/web`, a Repo of work | `"ask"` | `"ask"` | `"ask"` | `"ask"` |
| `crexi/data`, a Repo of work with a merge queue | `"auto"` | `"ask"` | `"ask"` | `"ask"` |

The `.lander.toml` of a Repo can also set a gate to `"ask"`. That `"ask"` wins over each table of `config.toml`. See the next section.

## .lander.toml

This example is the Crexi data repo:

```toml
# .lander.toml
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

The merge of a PR to `develop` puts the commit on dev. Dev is live when `develop` contains the commit, and the newest passed run of the deploy workflow on `develop` contains it. Then the mission opens a promotion PR from `develop` to `main`, or the open one carries the commit. The merge of the promotion PR puts the commit on prod. The two rungs have no `qa` part, so each rung uses the `skill` kind, and the first prompt states the `qa_skill` of the harness for each rung.

| Key | Example | Default | Value |
|---|---|---|---|
| `rungs` | `rungs = []` | None. The key is necessary. | The rungs of the Repo, in the order of the climb. A Repo with no deploy target declares `rungs = []`. |
| `rungs.name` | `name = "dev"` | None. The key is necessary. | `"dev"`, `"staging"`, or `"prod"`. The rungs go in this order, and each name is used one time. |
| `rungs.live` | `live = [{ kind = "branch", branch = "main" }]` | None. The key is necessary. | One or more `live` strategies. The commit is live on the rung when all of them hold. |
| `rungs.promote` | `promote = { kind = "none" }` | None. The key is necessary. | One `promote` strategy. |
| `rungs.qa` | `qa = { kind = "skill", skill = "qa" }` | `{ kind = "skill" }` | One `qa` strategy. |
| `rungs.status` | `status = "In QA (staging)"` | No value | The name of a status of the Tracker. When the merge commit of a payload is live on the rung, Lander sets the status on its Issue one time: the workflow state of the Linear team with this name, or the option of the Status field with this name in each open GitHub Project of the Issue that has it. With no value, Lander writes nothing to the Issue. The README tells which automations of Linear and GitHub Projects to turn on with it. |
| `merge`, `promote_prod`, `start_project`, `post_review` | `merge = "ask"` | No value | `"ask"` makes the gate of this Repo wait for the yes of the user, whatever `config.toml` sets. A Repo cannot set a gate to `"auto"`. Only `config.toml` can do that. |

### Strategies

A strategy is a table with a `kind` key and the keys of that kind.

| Part | Example | Meaning |
|---|---|---|
| `live` | `{ kind = "branch", branch = "develop" }` | Live when the branch contains the commit. |
| `live` | `{ kind = "workflow", workflow = "deploy.yml", branch = "develop" }` | Live when the newest run of the workflow on the branch that passed contains the commit. |
| `live` | `{ kind = "deployment", environment = "production" }` | Live when the newest GitHub deployment to the environment that succeeded contains the commit. |
| `live` | `{ kind = "command", command = "./scripts/is-live.sh" }` | Live when the command exits with 0. Lander runs it in the folder of the Repo, with the commit as its last argument. A command that runs for more than 60 seconds does not hold. |
| `promote` | `{ kind = "none" }` | No promotion. The commit gets to the rung with the merge of its PR, or in another way that Lander does not see. |
| `promote` | `{ kind = "pull_request", from = "develop", to = "main" }` | The mission opens a promotion PR from the branch `from` to the branch `to`. An open promotion PR carries each new commit of `from`, so the mission opens no second one. |
| `promote` | `{ kind = "workflow", workflow = "promote.yml" }` | The mission starts the workflow. |
| `promote` | `{ kind = "command", command = "./scripts/promote.sh" }` | The mission runs the command. |
| `qa` | `{ kind = "skill", skill = "qa" }` | The team prefers the skill for QA. With no `skill` key, the team prefers the QA skill of the harness. If the config names no QA skill, the first prompt states no method, and the mission chooses how to check the change. |
| `qa` | `{ kind = "command", command = "./scripts/qa.sh" }` | The team prefers the command for QA. |
| `qa` | `{ kind = "instructions", file = "docs/qa.md" }` | The team prefers the instructions in the file of the Repo for QA. |

Lander does no promotion itself. The first prompt of each mission states the promotion that the team prefers for each rung whose kind is not `none`. Telemetry tells the mission when a commit can go to a rung, and the mission does the promotion. Telemetry follows each promotion PR as it follows a change PR, and links it to each payload whose merge commit it carries.

While a merge commit waits for a rung, telemetry tells the mission every 30 minutes that the commit is not live there yet. The wait starts at the merge for the first rung, and at the QA pass on the rung before it for each other rung. A promotion that waits for the yes of the user waits from the yes, when the yes comes later. The mission checks why, for example with `gh run list`, and tells the user only when something looks wrong. No key sets the 30 minutes.

### QA

Lander requires the result of QA, not a method. The first prompt states the QA that the team prefers on each rung, from its `qa` part. The harness chooses how to run the QA. QA passes when the live change meets each acceptance criterion of its Issue on the rung, with no failure and no warning.

When the merge commit is live on a rung, the mission reports the result:

```sh
lander qa report <issue> <rung> pass|fail < evidence.jsonl
```

`<issue>` is the key or the URL of the Issue of the payload. Put a key in quotes, for example `'#14'`, because `#` starts a comment in the shell. The evidence comes on stdin. Each line is one JSON object with a command that the QA ran and its output:

```json
{"command": "curl -fsS https://dev.example.com/health", "output": "ok"}
```

Lander writes one `qa_run` row for the merge commit that is live on the rung, and one `evidence` row for each line. It refuses a report with no evidence. It also refuses a report for a rung where the merge commit is not live, or where it has a report already. The mission posts the evidence to the Issue with the writing skill.

After a QA pass, the merge commit climbs to the next rung. After a QA pass on the last rung, the payload is landed, and telemetry closes the Issue if GitHub or Linear did not close it. After a QA failure, the mission opens a fix PR for the same Issue. The merge commit of the fix climbs again from the first rung.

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
- A `qa` kind gives `preference`, the QA that the team prefers, for the first prompt. It also gets the `qa_skill` of the harness. With no method, it gives `undefined`, and the mission chooses how to check the change.
