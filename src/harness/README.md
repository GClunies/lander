# harness

The contract that each harness meets, and one folder for each adapter, for example `src/harness/flywheel`. Only `src/harness/<name>` imports the SDK or the files of the harness `<name>`.

- `contract.ts` holds the interface `HarnessAdapter` and its types.
- `registry.ts` gives the adapter of a harness name.
- `adapters.ts` lists the registration of each adapter, and gives the adapter of a harness name.
- `command.ts` runs the command of a harness in the interactive login shell of the user.
- `rex.ts` runs the `rex` CLI, opens the tab of a mission, tells when its program exits, and moves the focus to the tab.
- `program-status.ts` reads the status of a tab from its OSC 7501 records. `docs/architecture-intent/program-status.md` holds its rules.
- `flywheel` is the Flywheel adapter. `docs/architecture-intent/flywheel.md` holds its rules.
- `claude` is the Claude adapter. `docs/architecture-intent/claude.md` holds its rules.
- `docs/architecture-intent/harness.md` holds the rules of the contract.
- `docs/harness-spike.md` records how each harness does each operation.

The tests of the contract are in `tests/harness`:

- `contract.ts` holds `testContract`, the contract test suite. Each adapter runs it.
- `fake.ts` holds `fakeHarness`, an adapter with no real harness. Other tests use it.
- `flywheel` holds the unit tests of the Flywheel adapter. They use messages that Flywheel sent in real runs.
- `claude` holds the unit tests of the Claude adapter. They use outputs of Rex and Claude from real runs.

`tests/integration/flywheel.test.ts` runs the contract suite against the installed `flywheel`. `tests/integration/mission.test.ts` runs one mission with it: the start, a delivered signal, and the resume after its tab closes. Run `bun run test:flywheel` in a Rex tab of a session of your own. Each mission tab opens in the session of that tab. `bun run test` and CI do not run them.

`tests/integration/claude.test.ts` runs the contract suite against the installed `claude`. Run `bun run test:claude` in a Rex tab. Each test gets a new worktree of the repo `$TMPDIR/lander-claude-repo`. Before the first run, run `claude` in that repo and pick "Yes, I trust this folder".
