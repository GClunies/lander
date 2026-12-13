# harness

The contract that each harness meets, and one folder for each adapter, for example `src/harness/flywheel`. Only `src/harness/<name>` imports the SDK or the files of the harness `<name>`.

- `contract.ts` holds the interface `HarnessAdapter` and its types.
- `registry.ts` gives the registration of a harness name: the adapter, and the setup data of the harness.
- `adapters.ts` lists the registration of each adapter, and gives the adapter and the setup data of a harness name.
- `setup.ts` holds `HarnessSetup`, the setup data of each adapter, which `lander doctor` checks: how the harness reads each shared skill folder: by itself, only through a folder of its own, with a command that shows that folder and the repair command, or not at all, with the command that repairs each skill.
- `command.ts` gives the line that the shell of a Rex tab runs for the command of a harness, and runs a command of the `.lander.toml` of a Repo in the interactive login shell of the user. An abort kills each process of the session of the shell, because an interactive shell ignores SIGTERM.
- `rex.ts` runs the `rex` CLI, opens the tab of a mission, tells when its program exits, and moves the focus to the tab. It also checks for `lander doctor` that the Rex server runs.
- `program-status.ts` reads the status of a tab from its OSC 7501 records. `docs/architecture-intent/program-status.md` holds its rules.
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
- `program-status.test.ts` checks the status that OSC 7501 records give. It uses records and events that Rex sent in real runs.

`tests/integration/flywheel.test.ts` runs the contract suite against the installed `flywheel`. `tests/integration/mission.test.ts` runs one mission with it: the start, a delivered signal, and the resume after its tab closes. Run `bun run test:flywheel` in a Rex tab of a session of your own. Each mission tab opens in the session of that tab. `bun run test` and CI do not run them.

`tests/integration/claude.test.ts` runs the contract suite against the installed `claude`. Run `bun run test:claude` in a Rex tab. Each test gets a new worktree of the repo `$TMPDIR/lander-claude-repo`. Before the first run, run `claude` in that repo and pick "Yes, I trust this folder". The test of a folder where Claude asks first makes a new Git repo in `$TMPDIR`, and it closes the tab at the trust dialog.

`tests/integration/skills.test.ts` checks the shared skill folders that each adapter declares against the installed `claude`, `codex`, and `flywheel`, and runs the repair command of a Repo. Run `bun run test:skills`. It changes no folder of a harness in the home folder. `bun run test` and CI do not run it.

`tests/integration/openai.test.ts` runs the contract suite against the installed `codex`. Run `bun run test:openai` in a Rex tab. Set `LANDER_OPENAI_REPO` to a Git repo that you trust in Codex. Each test works in a new folder in that repo. The test of a folder where Codex asks first makes a new Git repo in `$TMPDIR`, and it closes the tab at the trust dialog. `bun run test` and CI do not run it.
