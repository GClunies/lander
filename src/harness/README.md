# harness

The contract that each harness meets, and one folder for each adapter, for example `src/harness/flywheel`. Only `src/harness/<name>` imports the SDK or the files of the harness `<name>`.

- `contract.ts` holds the interface `HarnessAdapter` and its types.
- `registry.ts` gives the adapter of a harness name.
- `adapters.ts` lists the registration of each adapter, and gives the adapter of a harness name.
- `command.ts` runs the command of a harness in the interactive login shell of the user.
- `rex.ts` opens the tab of a mission, tells when its program exits, and gives the status that its program sends with OSC 7501.
- `lines.ts` reads the output of a program line by line.
- `flywheel` is the Flywheel adapter. `docs/architecture-intent/flywheel.md` holds its rules.
- `openai` is the OpenAI adapter, for the Codex CLI. `docs/architecture-intent/openai.md` holds its rules.
- `docs/architecture-intent/harness.md` holds the rules of the contract.
- `docs/harness-spike.md` records how each harness does each operation.

The tests of the contract are in `tests/harness`:

- `contract.ts` holds `testContract`, the contract test suite. Each adapter runs it.
- `fake.ts` holds `fakeHarness`, an adapter with no real harness. Other tests use it.
- `flywheel` holds the unit tests of the Flywheel adapter. They use messages that Flywheel sent in real runs.
- `openai` holds the unit tests of the OpenAI adapter. They use messages that Codex sent in real runs.
- `rex.test.ts` checks the status that OSC 7501 records give. It uses events that Rex sent in real runs.

`tests/integration/flywheel.test.ts` runs the contract suite against the installed `flywheel`. Run `bun run test:flywheel` in a Rex tab. Each mission tab opens in the session of that tab. `bun run test` and CI do not run it.

`tests/integration/openai.test.ts` runs the contract suite against the installed `codex`. Run `bun run test:openai` in a Rex tab. Set `LANDER_OPENAI_REPO` to a Git repo that you trust in Codex. Each test works in a new folder in that repo. `bun run test` and CI do not run it.
