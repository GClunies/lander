# harness

The contract that each harness meets, and one folder for each adapter, for example `src/harness/flywheel`. Only `src/harness/<name>` imports the SDK or the files of the harness `<name>`.

- `contract.ts` holds the interface `HarnessAdapter` and its types.
- `registry.ts` gives the registration of a harness name: the adapter, and the setup data of the harness.
- `adapters.ts` lists the registration of each adapter, and gives the adapter and the setup data of a harness name.
- `setup.ts` holds `HarnessSetup`, the setup data of each adapter, which `lander doctor` checks: how the harness reads each shared skill folder: by itself, only through a folder of its own, with a command that shows that folder and the repair command, or not at all, with the command that repairs each skill.
- `command.ts` gives the line that the shell of a Rex tab runs for the command of a harness, and runs a command of the `.lander.toml` of a Repo in the interactive login shell of the user. An abort kills each process of the session of the shell, because an interactive shell ignores SIGTERM.
- `rex.ts` is the one module that runs the `rex` CLI. It finds rex one time for each process: on the `PATH`, then in `$REX_BIN_DIR`, then in the folder where the Rex app installs it on a Mac, then in `/Applications/Rex.app`. Each Rex call of a process that found no rex fails with an error that names the four places. It opens the tab of an agent in the Rex session of its Repo, tells when its program exits, gives the lines of `rex events` of a tab, and moves the focus to the tab and has the Rex app show it. It also checks for `lander doctor` that the Rex server runs.
- `program-status.ts` reads the status of a tab from its OSC 7501 records, with the Rex calls of `rex.ts`. `docs/architecture-intent/program-status.md` holds its rules.
- `lines.ts` reads the output of a program line by line.
- `stoppable.ts` makes a status stream that ends at once when its consumer stops it, also while it waits for the next status. An async generator takes a stop only at its next `yield`, so each adapter gives its statuses through `stoppable`.
- `flywheel` is the Flywheel adapter. `docs/architecture-intent/flywheel.md` holds its rules.
- `claude` is the Claude adapter. `docs/architecture-intent/claude.md` holds its rules.
- `openai` is the OpenAI adapter, for the Codex CLI. `docs/architecture-intent/openai.md` holds its rules.
- `docs/architecture-intent/harness.md` holds the rules of the contract.
- `docs/harness-spike.md` records how each harness does each operation.

The tests of the contract are in `tests/harness`:

- `contract.ts` holds `testContract`, the contract test suite. Each adapter runs it.
- `fake.ts` holds `fakeHarness`, an adapter with no real harness. Other tests use it. `distrust` makes it ask the user first in a folder, as a trust dialog does, and `answer` acts the answer of the user.
- `flywheel` holds the unit tests of the Flywheel adapter. They use messages that Flywheel sent in real runs.
- `claude` holds the unit tests of the Claude adapter. They use outputs of Rex and Claude from real runs.
- `openai` holds the unit tests of the OpenAI adapter. They use messages that Codex sent in real runs.
- `rex.test.ts` checks where `rex.ts` finds rex, that each Rex call runs the rex that the process found, and how `rex.ts` opens a tab in the Rex session of a Repo and goes to a tab, with the fake rex of `bin`.
- `program-status.test.ts` checks the status that OSC 7501 records give. It uses records and events that Rex sent in real runs.

`tests/integration/flywheel.test.ts` runs the contract suite against the installed `flywheel`. `tests/integration/agent.test.ts` runs one agent with it: the start, a delivered signal, and the resume after its tab closes. Run `bun run test:flywheel` while the Rex server runs. The tabs of the contract suite open in the Rex session `lander tests`, and the tab of the agent test opens in the Rex session `data`, the name of its Repo. Make each session before the run, for example with `rex new data`: a suite fails at once when no Rex session has its label, so it makes no Rex session. `bun run test` and CI do not run them.

`tests/integration/claude.test.ts` runs the contract suite against the installed `claude`. Run `bun run test:claude` while the Rex server runs. Its tabs open in the Rex session `lander tests`, which you make before the run. Each test gets a new worktree of the repo `$TMPDIR/lander-claude-repo`. Before the first run, run `claude` in that repo and pick "Yes, I trust this folder". The test of a folder where Claude asks first makes a new Git repo in `$TMPDIR`, and it closes the tab at the trust dialog.

`tests/integration/skills.test.ts` checks the shared skill folders that each adapter declares against the installed `claude`, `codex`, and `flywheel`, and runs the repair command of a Repo. Run `bun run test:skills`. It changes no folder of a harness in the home folder. `bun run test` and CI do not run it.

`tests/integration/openai.test.ts` runs the contract suite against the installed `codex`. Run `bun run test:openai` while the Rex server runs. Its tabs open in the Rex session `lander tests`, which you make before the run. Set `LANDER_OPENAI_REPO` to a Git repo that you trust in Codex. Each test works in a new folder in that repo. The test of a folder where Codex asks first makes a new Git repo in `$TMPDIR`, and it closes the tab at the trust dialog. `bun run test` and CI do not run it.
