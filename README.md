# Lander

Lander is a terminal program that plans and executes software work with agents. It follows each unit of work until it is live and checked in production.

Lander runs on macOS. It needs these programs:

- [Bun](https://bun.com) 1.3.12, to build Lander.
- Rex. Lander opens one Rex tab for each mission.
- The `gh` CLI, signed in to github.com.
- One harness: Flywheel, Claude Code, or the Codex CLI.
- The `linear` CLI, signed in, if a Repo uses Linear.

## Install

Build the binary, and link it into a folder on your PATH:

```sh
git clone https://github.com/GClunies/lander.git
cd lander
bun install --frozen-lockfile
bun run build
mkdir -p ~/.local/bin
ln -sf "$PWD/dist/lander" ~/.local/bin/lander
```

`bun run build` writes one binary, `dist/lander`. The link stays correct after the next build. A mission in a Repo with rungs runs `lander qa report`, so `lander` must be on the PATH of the shell of your harness.

## Configure

After the install, run the setup. Open the board in a Rex tab, press `tab` to go to the chat box, type `/lander-setup`, and press `enter`:

```sh
lander
```

The setup asks one question at a time: the harness and its command, the chat, the skills, your Repos, the gates, the notifications, the auto missions, and the review queue. For most questions, select an option with `j` and `k`, and press `enter`. `enter` on an empty text keeps the current value. `←` goes back to the question before, and `esc` stops the setup and writes nothing. After the last question, the setup shows each change. Press `y` to write `config.toml`. The board and telemetry use the new values with no restart, and the setup then runs the checks of `lander doctor`.

Lander reads two files:

- `~/.config/lander/config.toml` holds your choices: the harness and its command, the skills of each harness, the gates, the review queue, and your Repos.
- `.lander.toml` in each Repo holds the rungs of the Repo and its gates. The team commits this file.

This `config.toml` is enough to start:

```toml
[mission]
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

You can also change one key of `config.toml` on the board. Press `,` to open the config menu. Press `j` and `k` to select a key, and `enter` to change it. Press `enter` to save the value, or `esc` to go back. The menu checks each value before it writes the file. After a change in the menu or in an editor, start the board again. Telemetry reads `config.toml` again before each poll when the file changed, so it needs no restart.

`docs/configuration.md` gives each key of the two files.

## Start telemetry

Telemetry polls GitHub and Linear every 60 seconds, and it delivers each new signal to its mission. Run it in a Rex tab, and keep it running:

```sh
lander telemetry
```

One telemetry process runs at a time. A second `lander telemetry` prints `Telemetry runs already.` and stops.

## Check the setup

```sh
lander doctor
```

`lander doctor` checks these things:

- The program of the mission command and of the chat command is on the PATH.
- `gh` is signed in to github.com.
- Rex runs, and telemetry runs.
- Each Repo has a `.lander.toml` that loads.
- `linear` is signed in, if a Repo uses Linear.
- The mission harness reads the shared skill folder of each skill of its table: `~/.agents/skills`, or `.agents/skills` of a Repo.

It prints each fault with the command that repairs it, for example `gh is not signed in to github.com. Repair: gh auth login`. With no fault, it prints `Lander finds no fault.` and exits with 0. It changes nothing.

Some harnesses read `~/.agents/skills` only through a folder of their own, for example `~/.claude/skills` for Claude. Lander does not read that folder, so `lander doctor` prints one note for it, with a command that shows the folder and a command that links it. A note does not change the exit code.

## Start a mission

Open the board in a Rex tab:

```sh
lander
```

On the board, press `⇧enter` on an Issue to start a mission for it. On a Project line, `⇧enter` starts one mission for the open Issues of the Project. With the gate `start_project = "ask"`, the default, press `y` at the question. [Keys](#keys) lists each key of the board.

Or start a mission from a shell:

```sh
lander mission start '#14'
lander mission start https://github.com/octocat/data/issues/14
lander mission start --project "Billing"
lander mission start --repo data "Fix the typo in the README"
lander mission plan '#14'
```

Put a key in quotes, because `#` starts a comment in the shell. A Repo has the name of its folder, for example `data` for `~/repos/data`. The mission opens in a new tab of the Rex session where you run the command. The command prints the mission and its tab, for example `Mission 3 runs in the Rex tab block:…`. Then it waits until the harness takes the first prompt, for example until you answer a trust dialog in the tab. If you close the tab first, the mission does not start, and the command prints the reason.

Lander keeps its state in `~/.local/share/lander/lander.db`. `docs/data-model.md` gives each table.

## Keys

The board has these keys. Press `?` on the board to see the same list.

| Key | What it does |
|---|---|
| `j ↓` | Move down, or scroll the detail pane or the help down. |
| `k ↑` | Move up, or scroll the detail pane or the help up. |
| `h ←` | Close the group of the selected line. |
| `l →` | Open the selected group. |
| `enter` | Open the selected Project or Issue in the detail pane. |
| `esc` | Close the detail pane, or clear the filter. |
| `/` | Filter the Issues by ID and title. `enter` keeps the filter, and `esc` clears it. |
| `d` | Show or hide the landed Issues. |
| `R` | Read the database again. |
| `,` | Open the config menu, to change the settings of `config.toml`. |
| `?` | Show all keys. |
| `q` | Quit. |
| `⇧enter` | Start a mission for the selected Issue or Project, or the review of the PR of the review queue. |
| `p` | Start a plan mission for the selected Issue or Project. |
| `t` | Go to the Rex tab of the mission, and resume a lost mission first. |
| `s` | Skip the PR of the review queue, and load the next PR. |
| `y` | Say yes to the draft review, or to the promotion to prod when its Repo asks for the yes. |
| `tab` | Move the focus to the chat box, and back to the board. In the chat box, type `/lander-setup` to start the setup. |
| `c` | Hide or show the chat box. |
| `+` | Make the chat box taller. |
| `-` | Make the chat box shorter. |
| `m` | Say yes to the merge of a mergeable PR, when its Repo asks for the yes. |
| `w` | Show the last texts that the mission of the selected line wrote. |

## Work on Lander

Read `AGENTS.md` first. It gives the rules and the commands to run before a PR. `GLOSSARY.md` defines the words of the product. `docs/proof.md` holds the evidence that Lander does what the Brief asks.
