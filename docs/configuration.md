# Configuration

Lander reads two TOML files when it starts:

- `~/.config/lander/config.toml` holds the choices of the user.
- `.lander.toml` in each Repo holds the rungs and the merge mode of the Repo. The team commits this file.

Lander reads each file one time, at start. A bad file stops Lander with one error. The error names the file, the key, and the correct form:

```text
/Users/me/.config/lander/config.toml: chat.height_percent must be an integer from 10 to 90.
```

## config.toml

If the file does not exist, Lander starts with the defaults. This example sets each key:

```toml
# ~/.config/lander/config.toml
[mission]
harness = "flywheel"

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
```

| Key | Example | Default | Value |
|---|---|---|---|
| `mission.harness` | `harness = "claude"` | `"flywheel"` | The harness of each mission: `"flywheel"`, `"claude"`, or `"openai"`. |
| `chat.harness` | `harness = "claude"` | The value of `mission.harness` | The harness that answers the board chat. |
| `chat.command` | `command = "claude --model haiku --permission-mode plan"` | The program of the chat harness, for example `"claude"` | The command that answers the board chat. |
| `chat.height_percent` | `height_percent = 40` | `30` | The default height of the chat box, as a percent of the board height. It is an integer from 10 to 90. |
| `harness.<name>.command` | `command = "claude --model fable --permission-mode auto"` | The program of the harness: `"flywheel"`, `"claude"`, or `"codex"` for `openai` | The command that starts the harness in the Rex tab of a mission. |
| `harness.<name>.plan_skill` | `plan_skill = "grilling"` | No skill | The skill of a plan mission. With no skill, the mission uses the plan mode of the harness. |
| `harness.<name>.work_skill` | `work_skill = "pstack:poteto-mode"` | No skill | The skill of a mission that executes a payload. |
| `harness.<name>.qa_skill` | `qa_skill = "qa"` | No skill | The QA skill for a rung with no `qa` part. With no skill, the QA probe gets a generic direction. |
| `harness.<name>.review_skill` | `review_skill = "pr-review"` | No skill | The skill of a review mission. |
| `harness.<name>.writing_skill` | `writing_skill = "simple-english"` | The writing skill of Lander | The skill that a mission loads before it writes text in the name of the user. |
| `review_queue.enabled` | `enabled = false` | `true` | `false` turns off the review queue. |
| `review_queue.only_matching` | `only_matching = true` | `false` | `true` keeps out each PR that matches no rule. |
| `review_queue.rules` | `rules = [{ title = "^fix" }]` | `[]` | The rules of the review queue, in order. |
| `repos` | `repos = [{ path = "~/repos/data" }]` | `[]` | The Repos of the user. |
| `repos.path` | `path = "~/repos/data"` | None. The key is necessary. | The folder of the Repo. It is an absolute path, or a path that starts with `~/`. |

### The command of a harness

Lander starts each harness with its command, as you wrote it. Lander adds only what the harness contract needs, for example the first prompt of a mission. It adds no permission flag. It never reads or changes the configuration of a harness: its permissions, its trust list, its sign-in, or its settings. To choose a model or a permission mode, put the flag in the command.

The chat has its own command, because the chat only answers questions. Make the chat command read-only, for example with `--permission-mode plan` for Claude. If `config.toml` has no `chat.command`, the chat uses the program of its harness with no flag. It does not use the command of `[harness.<name>]`.

### Skills

Each harness has its own table of skills: `[harness.flywheel]`, `[harness.claude]`, and `[harness.openai]`. A skill key with no value gives the built-in behavior of the harness. For `writing_skill`, no value gives the writing skill of Lander. To give a skill key no value, leave out the key, or set it to `""`.

A rule of the review queue has one key:

| Key | Example | The rule matches a PR that |
|---|---|---|
| `title` | `{ title = "^fix" }` | has a title that matches the regular expression. |
| `team` | `{ team = "crexi/data-eng" }` | asks the GitHub team for a review. |
| `author` | `{ author = "octocat" }` | has this GitHub login as its author. |
| `paths` | `{ paths = ["models/**"] }` | changes a path that matches one of the globs. |

The order of the rules gives the order of the queue. A PR that matches no rule goes last.

## .lander.toml

This example is the Crexi data repo:

```toml
# .lander.toml
merge = "github"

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

The merge of a PR to `develop` puts the commit on dev. Dev is live when `develop` contains the commit and the deploy workflow passed on `develop`. A promotion PR from `develop` to `main` puts the commit on prod. The two rungs have no `qa` part, so each rung uses the `skill` kind.

| Key | Example | Default | Value |
|---|---|---|---|
| `rungs` | `rungs = []` | None. The key is necessary. | The rungs of the Repo, in the order of the climb. A Repo with no deploy target declares `rungs = []`. |
| `rungs.name` | `name = "dev"` | None. The key is necessary. | `"dev"`, `"staging"`, or `"prod"`. The rungs go in this order, and each name is used one time. |
| `rungs.live` | `live = [{ kind = "branch", branch = "main" }]` | None. The key is necessary. | One or more `live` strategies. The commit is live on the rung when all of them hold. |
| `rungs.promote` | `promote = { kind = "none" }` | None. The key is necessary. | One `promote` strategy. |
| `rungs.qa` | `qa = { kind = "skill", skill = "qa" }` | `{ kind = "skill" }` | One `qa` strategy. |
| `merge` | `merge = "ask"` | `"github"` | With `"github"`, GitHub decides the merge. With `"ask"`, the merge waits for the yes of the user on the board. |

### Strategies

A strategy is a table with a `kind` key and the keys of that kind.

| Part | Example | Meaning |
|---|---|---|
| `live` | `{ kind = "branch", branch = "develop" }` | Live when the branch contains the commit. |
| `live` | `{ kind = "workflow", workflow = "deploy.yml", branch = "develop" }` | Live when a run of the workflow on the branch passed, and the run contains the commit. |
| `live` | `{ kind = "deployment", environment = "production" }` | Live when a GitHub deployment of the commit to the environment succeeded. |
| `live` | `{ kind = "command", command = "./scripts/is-live.sh" }` | Live when the command exits with 0. |
| `promote` | `{ kind = "none" }` | Lander does nothing. The commit gets to the rung with no promotion, for example with the merge of its PR. |
| `promote` | `{ kind = "pull_request", from = "develop", to = "main" }` | A promotion PR from the branch `from` to the branch `to`. |
| `promote` | `{ kind = "workflow", workflow = "promote.yml" }` | Lander starts the workflow. |
| `promote` | `{ kind = "command", command = "./scripts/promote.sh" }` | Lander runs the command. |
| `qa` | `{ kind = "skill", skill = "qa" }` | The QA probe loads the skill. With no `skill` key, it loads the QA skill of the harness. If the config names no QA skill, the probe gets a generic direction. |
| `qa` | `{ kind = "command", command = "./scripts/qa.sh" }` | The QA probe runs the command. |
| `qa` | `{ kind = "instructions", file = "docs/qa.md" }` | The QA probe follows the instructions in the file. |

## Add a kind

A kind is one module in `src/core/config/kinds/<part>/`. Lander loads each module in that folder. No other code changes.

```ts
import { text } from "../../field.ts";
import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface LiveKinds {
    /** Live when a tag that matches the pattern contains the commit. */
    tag: { tag: string };
  }
}

export default defineKind("live", "tag", { tag: text('a tag pattern, for example "v*"') });
```

The module adds its kind to the interface of its part: `LiveKinds`, `PromoteKinds`, or `QaKinds`. Then `defineKind` gives the check of each key.
