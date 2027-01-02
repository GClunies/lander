# Lander

Lander is a terminal program that executes software work with agents. It follows each unit of work until it is live and checked in production.

Lander runs on macOS. It needs these programs:

- Rex, with Remote Control on in the Rex app. Lander opens one Rex tab for each agent. To go to the tab of an agent, with `t` on the board or with `lander review`, Lander has the Rex app show the Rex session of the tab with a client action, and a client action needs Remote Control.
- The `gh` CLI, signed in to github.com.
- One harness: Flywheel, Claude Code, or the Codex CLI.
- The `linear` CLI, signed in, if a Repo uses Linear.
- `npx`, which comes with Node.js, to install the skills of Lander.

## Install

Lander comes as one binary for macOS on Apple silicon (arm64). Each GitHub Release of Lander holds the binary and its SHA-256 checksum. These commands download the binary of the latest release into a new temp folder, check it, and move it to `~/.local/bin/lander`:

```sh
cd "$(mktemp -d)" &&
  curl -fsSLO https://github.com/GClunies/lander/releases/latest/download/lander-darwin-arm64 &&
  curl -fsSLO https://github.com/GClunies/lander/releases/latest/download/lander-darwin-arm64.sha256 &&
  shasum -a 256 -c lander-darwin-arm64.sha256 &&
  chmod +x lander-darwin-arm64 &&
  mkdir -p ~/.local/bin &&
  mv lander-darwin-arm64 ~/.local/bin/lander
```

Each command runs only when the command before it succeeds. So a binary that does not match its checksum stays out of `~/.local/bin`. The `mv` replaces an old `lander` there, also a link to `dist/lander` of a checkout. `curl` marks no download for quarantine, so macOS shows no Gatekeeper prompt when the binary first runs.

`lander --version` prints the version that you installed.

`~/.local/bin` must be on your PATH. An agent in a Repo with rungs runs `lander qa report`, so `lander` must also be on the PATH of the shell of your harness.

A checkout of this repository is for the development of Lander. `CONTRIBUTING.md` gives the build from source.

Then install the three skills of Lander for your agent:

```sh
npx skills add GClunies/lander --skill lander -g -a universal -y
npx skills add GClunies/lander --skill lander-setup -g -a universal -y
npx skills add GClunies/lander --skill lander-writing -g -a universal -y
```

The `lander` skill tells your agent to run `lander guide` and to follow it. The guide comes from the binary, so it matches the version that you installed. The `lander-setup` skill runs the setup. The `lander-writing` skill is the writing skill of each agent when `config.toml` names no other one.

## Upgrade

Telemetry reads the latest GitHub Release of Lander every 5 minutes, with no sign-in. The key `release_check_minutes` of `config.toml` changes the time. When a newer release exists, the header of the board shows its version and the number of its merged PRs, for example `Lander 0.3.0 is out, with 4 merged PRs. Press u to upgrade.`, and `lander doctor` prints a note.

- Press `u` on the board. Lander downloads the binary and its checksum, replaces the binary only when the checksum matches, and opens the board of the new version in the same pane.
- Or run `lander upgrade`. It reads the latest release, installs it when it is newer, and prints `Lander upgraded from 0.2.1 to 0.3.0.`. The next board restarts telemetry on the new version.

A download that fails, or a checksum that does not match, leaves the installed binary as it was, and Lander prints one line with the reason. A source build reads no release and does not upgrade.

## Configure

Open the board in a Rex tab:

```sh
lander
```

With no `config.toml`, the board shows `New here? Ask your agent to set up Lander.` Start your harness in any place where it can run the `lander` CLI, for example in a Rex pane next to the board, and ask your agent to set up Lander. The agent runs the `lander-setup` skill in three stages:

1. Start: the harness and its command, one Repo and its GitHub repositories or Linear teams, and a `.lander.toml` with `rungs = []` when the Repo has none. Then the agent runs `lander doctor`.
2. The automations of GitHub Projects or of Linear that let your team see work move.
3. Tune: the rungs, QA, the skills, the gates, the notifications, and the review queue.

The agent asks one question at a time and gives its recommended answer first. You can stop after any stage. To go on later, ask your agent to tune Lander. `lander guide` and the help screen of the board (`?`) show the next setup step until the config has it. The board and telemetry use the new values with no restart.

Lander reads two files:

- `~/.config/lander/config.toml` holds your choices: the harness and its command, the skills of each harness, the gates, the review queue, your Repos, the columns of the board, and the short names of your Linear statuses.
- `.lander.toml` in each Repo holds the rungs of the Repo and its gates. The team commits this file.

This `config.toml` is enough to start:

```toml
[agent]
harness = "claude"

[harness.claude]
command = "claude --model fable --permission-mode auto"

[[repos]]
path = "~/repos/data"
github = ["octocat/data"]
```

Lander starts the harness with your `command` as you wrote it. Put the model and the permission mode of the harness in the command.

A Repo with no deploy target needs only this `.lander.toml`:

```toml
rungs = []
```

You can also change one key of `config.toml` on the board. Press `,` to open the config menu. Press `j` and `k` to select a key, and `enter` to change it. Press `enter` to save the value, or `esc` to go back. The menu checks each value before it writes the file. The board reads `config.toml` and the `.lander.toml` of each Repo again every 15 seconds, and telemetry before each poll, so a change in the menu, in an editor, or by your agent needs no restart.

`docs/configuration.md` gives each key of the two files.

## Statuses in Linear and GitHub Projects

Each Issue has a status and a phase, and Lander shows both in the detail pane of the Issue. The status is the built-in issue status of a GitHub Issue, or the workflow state of a Linear Issue. The phase is the type that GitHub or Linear stores with the status:

| Phase | Linear type | GitHub category |
|---|---|---|
| Triage | `triage` | none |
| Backlog | `backlog` | `backlog` |
| Planned | `unstarted` | `planned` |
| Started | `started` | `started` |
| Completed | `completed` | `completed` |
| Cancelled | `canceled` | `not_planned` |
| Duplicate | `duplicate` | `duplicate` |

- A Linear team can give its statuses any name, because the phase does not come from the name. A review status and a QA status are both in the phase Started.
- To show a long Linear status under a short name in the list of the board, give it one in `[linear.status_names]` of `config.toml`, for example `"Waiting for QA" = "QA"`. The detail pane keeps the name of Linear, and Lander never sends the short name to Linear.
- An open GitHub Issue with no status is in Backlog, and a closed one is in Completed.
- To change the status, edit the field `Status` in the detail pane, or run `lander issue edit <issue> --status <status>`. On a GitHub Issue, "Done" closes the Issue, and "Todo" opens it again. To set "Duplicate", use GitHub, because GitHub needs the other Issue for it.
- To change the Status of a GitHub Issue in one GitHub Project, run `lander issue edit <issue> --status <status> --status-project <project>`.

When an agent starts on an Issue in Triage, Backlog, or Planned, Lander sets the status that says that the work started:

- On a GitHub Issue, it is the first status in the phase Started, which is "In progress" by default.
- On a Linear Issue, it is the status that the workflow settings of its team give for the start of work in Git. A team with no such setting gets no change.
- An agent of a Project sets it on a blocked Issue only after the last blocker closes or merges.
- Lander sets it one time for each start. If a person changes the status after the start, that status stays.

From there, the automations of Linear and of GitHub Projects move the Issue through its statuses up to the merge. After the merge, only Lander knows when the merge commit is live on a rung. Give a rung a `status` in `.lander.toml`, and Lander sets that status on the Issue when the merge commit is live on the rung:

```toml
[[rungs]]
name = "staging"
live = [{ kind = "branch", branch = "staging" }]
promote = { kind = "none" }
status = "In QA (staging)"
```

- For a Linear Issue, the status is the workflow state of its team with the same name.
- For a GitHub Issue, the status is the option of the Status field with the same name, in each open Project of the Issue that has the option. An Issue in no open Project gets no status of a rung. Lander does not set the built-in status of the Issue for a rung.
- The name must be the same, also in upper case and lower case. `lander doctor` reports each `status` that the Linear team of the Repo does not have, or that no open GitHub Project linked to the repository has.
- Lander sets the status one time for each merge commit and rung. If a person moves the card after that, the card stays there. After a QA failure, the merge commit of the fix PR climbs again, and Lander sets each status again.
- The stage of an Issue is not its status or its phase. Lander computes the stage and reads neither of them for it. A status that Lander or a person sets changes the work in Lander only when it closes or opens the Issue.
- A rung with no `status` writes nothing to the Issue.
- When a GitHub Issue is landed and a rung set a `status`, Lander sets the Status of its Project items to "Done" once. With `close_issue = "ask"`, Lander waits until the Issue is closed. "Done" is the default option of the Status field of a GitHub Project. `lander doctor` reports each open GitHub Project that has an option of a `status` and no option "Done".

To set the Status field of a GitHub Project, the sign-in of `gh` needs the scope `project`:

```sh
gh auth refresh --hostname github.com --scopes project
```

### Who closes an Issue

By default, you close an Issue when it is done. This means it passed QA on the last rung, or its PR merged in a Repo with no QA rungs. In both cases, each workflow run that the merge started must also pass. To let Lander close an open Issue once, set `close_issue = "auto"` under [`[gates]`](docs/configuration.md#gates) in `config.toml`. If you reopen it, Lander leaves it open. Both choices close a GitHub Issue as Completed and move a Linear Issue to the first completed status of its team.

GitHub can close an Issue at merge, before QA. To keep it open, go to the GitHub repository, open **Settings > General > Issues**, and clear **Auto-close issues with merged linked pull requests** ([GitHub docs](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/managing-auto-closing-issues)). GitHub has no API for this setting. `Closes #<n>` in the PR body still links the PR to the open Issue. If GitHub already closed the Issue, Lander offers no close action.

Turn on these automations of Linear, in Team settings > Issues > Rules > Pull request and commit automations of each team ([Linear docs](https://linear.app/docs/github-integration)):

- The rules for a PR that is drafted, opened, has a review requested, and is ready for merge, for example to "In Progress" and "In Review".
- The rule for a merged PR. Linear moves the Issue to "Done" at merge by default. Choose an open status such as "Merged" or "In QA" to keep it open until QA passes.
- The branch-specific rules, if the PRs of a Repo merge to a branch such as `develop` that is not the default branch.

Turn on these built-in workflows of a GitHub Project, in the Workflows menu of the Project ([GitHub docs](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-built-in-automations)):

- "Item added to project", for example to "Todo".
- "Pull request linked to issue", "Code changes requested", and "Code review approved", for example to "In Progress" and "In Review".
- "Item closed", to "Done". If GitHub closes an Issue at merge, Lander still sets the `status` of each rung on its Project items and restores "Done" when the Issue is landed.
- "Sync with issue status", if you want the Status of a Project item to follow the built-in status of its Issue. The sync works in both directions ([GitHub docs](https://docs.github.com/en/issues/tracking-your-work-with-issues/learning-about-issues/about-issue-statuses#syncing-statuses-with-projects)): a `status` of a rung with the same name as a built-in status, in any case, also changes the status of the Issue, for example "Done" closes the Issue even when `close_issue = "ask"`. Give each rung a name of its own as its `status`, for example "In QA (staging)".

## Start Lander

`lander` is the one command that starts Lander. Run it in a Rex tab:

```sh
lander
```

The board opens. When telemetry does not run, the board starts it in the background. Telemetry polls GitHub and Linear every 60 seconds. It stores each signal and shows it on the board. It sends a signal to your agent only when the agent must act. It keeps running after you quit the board with `q`, and after you close the tab of the board. So each agent gets its signals also when no board is open.

One telemetry process runs at a time. Telemetry that the board starts has no terminal. It writes its output and its warnings to `~/.local/share/lander/telemetry.log`. Before each poll, a log of more than 1,000,000 bytes keeps only its newer half.

These commands control telemetry:

| Command | What it does |
|---|---|
| `lander telemetry status` | Says whether telemetry runs, with its process ID, its build, and the path of its log. When telemetry of another build runs, it also gives the build of the binary. |
| `lander telemetry stop` | Stops telemetry cleanly. Telemetry starts no new poll, delivery, or resume. It waits up to 30 seconds for each delivery and resume that runs. The command prints what telemetry waits for, and it waits until telemetry stops. |
| `lander telemetry` | Runs telemetry in the foreground of the terminal. A second start prints `Telemetry runs already.` and stops. |

Each message starts with one line that tells you who sent it. A blank line separates the signals in the message.

```text
[Lander] Automatic message, not from the user.

Signal <id> from <origin>, for <target>: <fact>
Do: <next step>
Link: <url>
```

The origin is GitHub, Linear, or Lander. The target is the Issue key or `your request`. For a promotion PR, the signal names each Issue that the PR carries for that agent. A fact about the head commit of a PR names the commit. If a push replaces it, the agent gets no CI signal for the old commit. A failed run on the merge commit still goes to the agent.

If telemetry stops during a delivery, it cannot know if the harness got the signal. When it sends the signal again, it keeps the same ID and adds `(can be a repeat: telemetry stopped during its delivery)` at the end of the `Signal` line.

The header of the board shows a line when telemetry needs you:

- When telemetry stops, the board starts it again one time. If telemetry does not run after that, the line gives the reason and the path of the log.
- When telemetry of another build of Lander runs, for example after you install a new binary, the board stops it cleanly one time. Then the board starts telemetry of the new build. The line shows while this runs. If the board cannot stop the other build, the line gives the command that restarts it.

`lander --help` prints the usage of each command.

## Work with your agent

Your agent can run in any place where it can run the `lander` CLI. One layout is a Rex pane next to the board: split a pane with Rex, and start your harness in it. With the `lander` skill, your agent uses these commands:

| Command | What it does |
|---|---|
| `lander guide` | Prints the guide for an agent: what Lander is and how to work with it, the words of `GLOSSARY.md`, the usage of each command, and the next setup step. |
| `lander guide config` | Prints `docs/configuration.md`, the reference of each key of `config.toml` and `.lander.toml`. |
| `lander status` | Prints the board now: each line of the review queue, owner, Repo, Project, Issue, and request, with its stage, the whole reason of the stage, the state of its agent with the reason in words, for example `agent ■ needs you · stuck`, and the ID of the Rex tab of its agent. It needs no board that runs. |
| `lander landed --from <YYYY-MM-DD> --to <YYYY-MM-DD> [--json]` | Prints each done Issue and request in the range, in UTC and newest first: its PR, its merge commit, the CI of that commit, and each rung with its QA report, the commands of its evidence, and the run of its QA check. `--json` prints one JSON array. It reads only the database. |
| `lander metrics` | Prints how the agents went in a range of days, by harness and by Repo: the agents that ended and run, and how long they ran, the times that an agent needed you and the resumes, the time in a turn, waiting, and in needs you by reason and by stage, the QA failures that needed a fix PR, the time from open to merge of the merged PRs, and the Issues and requests done, given up, and running. `--from` and `--to` take local dates as YYYY-MM-DD, and the default is the 7 days through today. `--repo` and `--harness` keep one Repo or one harness. A measure that Lander cannot count shows `not counted`, and the end lists what it does not count. |

Each agent that Lander starts runs in its own Rex tab. Your agent uses the Rex skill for Rex, for example to read the screen of the tab of an agent by the ID that `lander status` gives. It can use the `lander` CLI in any way that it needs.

## Check the setup

```sh
lander doctor
```

`lander doctor` checks these things:

- The program of the agent command is on the PATH.
- `gh` is signed in to github.com.
- Rex runs, and telemetry runs.
- The disk of the data folder, `~/.local/share/lander`, has at least 5 GiB free. An agent does not start on a fuller disk.
- Each Repo has a `.lander.toml` that loads.
- `linear` is signed in, if a Repo uses Linear.
- The agent harness reads the shared skill folder of each skill of its table: `~/.agents/skills`, or `.agents/skills` of a Repo. If `lander-writing` is a skill of the table, a shared skill folder that the harness reads has it.
- The `status` of each rung names a workflow state of each Linear team of the Repo, and an option of the Status field of at least one open GitHub Project that is linked to each GitHub repository of the Repo. Each of these Projects that has an option of a `status` also has the option "Done".
- The default branch of each GitHub repository of a Repo requires a pull request.

It prints each fault with the command that repairs it, for example `gh is not signed in to github.com. Repair: gh auth login`. With no fault, it prints `Lander finds no fault.` and exits with 0. It changes nothing.

Some harnesses read `~/.agents/skills` only through a folder of their own, for example `~/.claude/skills` for Claude. Lander does not read that folder, so `lander doctor` prints one note for it, with a command that shows the folder and a command that links it. A default branch that requires no pull request also gives a note, with a command that shows its rules and a command that opens its settings on GitHub. One more note counts the worktrees of the agents and the branches under the branch prefix of each Repo, for example `lander/*`, with a command that shows the size of each worktree. A note does not change the exit code.

## Start an agent

On the board, press `⇧enter` on an Issue to start an agent for it. On a Project line, `⇧enter` starts one agent for the open Issues of the Project. With the gate `start_project = "ask"`, the default, press `y` at the question. When an open Issue with no merged PR blocks the Issue, Lander first asks a question that names each open blocker, and only `y` starts the agent. Lander starts no agent by itself. [Keys](#keys) lists each key of the board.

The line of each Repo names the columns of its Issues:

```text
   lander  36 Issues                 Phase  Status       Est  Blockers  PR         Agent        Updated
     Search  ━━━━━━━━━━  4/9
         #41  Search by label          ◑    In review                   CI failed  ● working        11m
         #38  Search by owner          ◔    Todo           3  #41 +1                                 5h
```

`Phase` shows the symbol of the phase, and the header names each symbol with its count. `Status` is the status of the Issue in GitHub or Linear, or its short name from `config.toml`. `Blockers` shows the first open blocker and the count of the others. `PR` says `CI failed`, `conflict`, `can merge`, or `open`. Press `c` to choose the columns and their order. `Assignees` and `Labels` are hidden at first. A column with no value does not show, and on a narrow board `Labels` and `Assignees` leave first, and then `Est`, `Updated`, and `Status`. On a Project line, the bar leaves first and then a long title is cut before the first column, down to no title when only the count fits. In a Project, the Issues that are furthest come first.

Lander also computes a stage for each Issue, which `lander status` shows, and the preview of the selected Issue gives its reason. The stage is `○ ready` before an agent starts, `○ blocked` while an open Issue blocks it, and `◐ started` while its agent has no open PR. Each later stage, from `◑ CI` to `✓ landed`, means that a PR is open or merged. After the merge, the Issue waits for each workflow run of the event `push` on the merge commit. It shows `◑ CI` while such a run is the last thing that it waits for, and `◑ CI failed` as soon as one fails, with the name of the workflow in the preview, and the `PR` column says `CI failed`. Then the agent finds out why the run failed, and runs it again, opens a fix PR, or asks you in its tab.

`● working` means that the agent moves forward. `needs you` means that only you can move the agent, and its glyph gives the reason: `?` a question, `!` a permission or a sign-in, `■` stuck, and `✕` lost contact. An idle agent shows `■ needs you` when no signal waits for delivery and the work waits for the agent, for example while it waits for your yes to end. A signal that needs no action never counts as waiting for delivery. Select the line to see the whole reason in the preview, and press `t` to go to the tab of the agent. Lander sends no message just because the agent is stuck, so you choose what to say.

The detail pane of an Issue shows the same in its `Lifecycle` section: one line with the steps from the agent to done, and one sentence that says what happens now and who acts, for example `The release job failed on main after the merge. The agent works on it.` To see each step with its time and its signals, press `enter` on the heading or click it.

With `close_issue = "ask"` (the default), `Lifecycle` offers `Close the Issue` when the Issue is done and still open, even after the agent ends. Click it or select it with `tab` and press `enter`. Confirm with `Close` or `enter`, or cancel with `Cancel` or `esc`. While the close is pending, `◌ pending` replaces the button.

Or start an agent from a shell:

```sh
lander start '#14'
lander start https://github.com/octocat/data/issues/14
lander start --project "Billing"
lander start --repo data "Fix the typo in the README"
lander start --pr https://github.com/octocat/data/pull/12
```

Put a key in quotes, because `#` starts a comment in the shell. With `--pr`, the agent takes over an open PR, by its URL or `owner/name#12`, and Lander follows that PR from the start. A Repo has the name of its folder, for example `data` for `~/repos/data`. The agent opens in a new tab of the Rex session of its Repo. That session has the first GitHub repository of the Repo as its label, for example `crexi/data`, or the name of the Repo when the Repo has no GitHub repository. Lander makes the session when Rex has no session with that label. The command prints the agent, the name of its tab, the Rex session, and the block ID of the tab, for example `Agent 3 runs in the Rex tab "#14 Export" of the Rex session crexi/data (block:…).` A request and a PR get no tab name, so the line says `a new Rex tab`. Then the command says that it waits, and it waits until the harness takes the first prompt, for example until you answer a trust dialog in the tab. When the harness has a session, the command prints it and exits with 0. If you close the tab first, the agent does not start, and the command prints the reason.

Lander keeps its state in `~/.local/share/lander/lander.db`. `docs/data-model.md` gives each table.

## End an agent

An agent runs until it ends, also after its work is done. When an Issue or request is landed, or merged in a Repo with no QA rungs, and each workflow run that its merge started passed, Lander gives its agent one done fact. Then the agent runs the after-merge steps of the agent instructions of the Repo, for example `AGENTS.md`, and each step that is left and that it can do itself. Then it writes a closing report in its tab: `Done` and what landed. A request, or a PR that an agent took over, has no detail pane, so its closing report also names what is still open, one line each. With the gate `end_agent = "ask"`, the default, the agent asks you in its tab whether to end and names what is still open, and you can go on in the chat first, for example to ask for one more step. After your yes, or at once with `end_agent = "auto"`, the agent adds each thing that is still open to its Issue as a follow-up, with `lander follow-up`, and runs `lander end` with its report on stdin. When its turn ends, telemetry closes its tab, removes its worktree, and deletes its local branch. Lander keeps the rows of the work, so `d` on the board shows the Issue, its detail pane shows the follow-ups, and `w` shows the closing report with the texts of the agent. After the upgrade to this version, each agent whose work was done already ends in the same way, with no done fact.

When each Issue of an agent closes or is deleted in its Tracker before the agent opens a PR, telemetry ends the agent on its next poll with no failed read of GitHub or Linear. A closed Issue then shows only with `d` or a filter, and a deleted Issue leaves the board. Telemetry writes the end to its log and sends a notification that names why the agent ended, its branch, and each commit there that is not on `origin/HEAD`. An agent with a PR stays until its Issues are done.

To end an agent yourself, press `E` on the line of its Issue, or run `lander end`:

```sh
lander end '#14'
lander end https://github.com/octocat/data/issues/14 --yes
```

The question names each commit of the branch of the agent that is not on `origin/HEAD`, and `y` ends the agent. Off a terminal, `lander end` needs `--yes`. An end closes the Rex tab of the agent, which ends its session. Lander keeps the worktree and the branch, so no commit is lost. The stage of an open Issue is then `○ ready`, or `○ blocked` while an open Issue with no merged PR blocks it, so `⇧enter` can start it again.

## Review a PR by hand

The review queue shows one PR at a time. To review another PR at once, give its URL or `owner/name#12` to `lander review`:

```sh
lander review https://github.com/octocat/data/pull/12
lander review 'octocat/data#12'
```

Put `owner/name#12` in quotes, because `#` starts a comment in the shell. The PR must be open, in a GitHub repository of one of your Repos. Lander opens a new Rex tab with a review agent for the PR. The tab of the queue stays open, and more than one review by hand can run at the same time. The rules of the queue do not apply. When the PR has a review agent already, Lander goes to its tab.

Each review by hand has its own line under the line of the queue. On that line, `t` goes to its tab, and `s` ends the review and closes its tab. With the gate `post_review = "ask"`, the default, the review agent shows its draft in its tab and asks you there before it posts the review, and its line shows that the agent needs you. The line leaves the board after your review on GitHub, or when the PR closes or merges.

## Keys

The board has these keys. Press `?` on the board to see the same list. The last line of the board shows the keys of the current view, and a notice takes their place until the next key.

| Key | What it does |
|---|---|
| `j ↓` | Move down, or scroll the detail pane or the help down. |
| `k ↑` | Move up, or scroll the detail pane or the help up. |
| `h ←` | Close the group of the selected line. |
| `l →` | Open the selected group. |
| `enter` | Open the selected Project or Issue in the detail pane. In the detail pane of an Issue, `enter` edits the selected field, first the title, shows or hides the steps on the heading `Lifecycle`, or starts the selected action under `Lifecycle` or a follow-up. A click with `cmd` on the key or on a PR opens it in the browser. |
| `a` | List the actions of the selected follow-up in the detail pane. |
| `tab` | Select the next field, `Lifecycle` heading, `Close the Issue` button, or follow-up of the Issue in the detail pane. |
| `⇧tab` | Select the previous field, `Lifecycle` heading, `Close the Issue` button, or follow-up of the Issue in the detail pane. |
| `esc` | Close the detail pane, or clear the filter. |
| `/` | Filter the Issues by ID, title, status, the short name of the status, phase, and Project, closed Issues too. A match on a Project shows all of its Issues. `enter` keeps the filter, and `esc` clears it. |
| `d` | Show or hide the closed Issues: Completed, Cancelled, and Duplicate. An Issue whose agent runs always shows. |
| `c` | Choose the columns of the board. `enter` shows or hides the selected column, `J` and `K` move it down and up, and `esc` closes the popup. Each change is saved at once in `config.toml`. |
| `R` | Read the database again. |
| `,` | Open the config menu, to change the settings of `config.toml`. |
| `?` | Show all keys. |
| `q` | Quit. |
| `⇧enter` | Start an agent for the selected Issue or Project, or the review of the PR of the review queue. |
| `t` | Go to the Rex tab of the agent, and resume a lost agent first. A lost agent whose harness never gave a session has nothing to resume, so Lander closes its tab and removes it, and you can start its work again. |
| `s` | Skip the PR of the review queue and load the next PR, or end a review by hand and close its tab. |
| `y` | Say yes to the promotion to prod when its Repo asks for the yes. |
| `w` | Show the last texts that the agent of the selected line wrote on its PRs and its Issues. |
| `E` | End the agent of the selected Issue, after a yes. The question names each commit of its branch that is not on `origin/HEAD`. Lander closes the Rex tab of the agent and keeps its worktree and its branch. The stage of an open Issue is then `○ ready` or `○ blocked`, and a closed Issue shows only with `d` or a filter. |

## Work on Lander

Read `AGENTS.md` first. It gives the rules and the commands to run before a PR. `GLOSSARY.md` defines the words of the product. `docs/brief.md` is the Brief: the goal, the decisions, and the constraints of Lander. `docs/proof.md` holds the evidence that Lander does what the Brief asks.
