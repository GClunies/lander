# Agent rules for Lander

Lander is a terminal program that executes software work with agents. These rules come from the Brief in `docs/brief.md`.

## Before a change

- Read `GLOSSARY.md`. Use each word of it with its one meaning.
- Read the files of `docs/product-intent` and `docs/architecture-intent` that your change touches. A conflict with a rule is a bug.

## The Bun version

Put `mise exec --` before each `bun` command of this repository, for example `mise exec -- bun run lint`. It runs the Bun version that `package.json` pins. The shell of a harness can put another Bun first on the PATH. If mise is not installed, run the commands without `mise exec --`, and first make sure that `bun --version` prints the pinned version.

## Before a PR

Run these commands. Each one must pass. CI runs the same `bun` commands on macOS.

```sh
mise exec -- bun install --frozen-lockfile
mise exec -- bun run lint
mise exec -- bun run check:boundaries
mise exec -- bun run check:architecture
mise exec -- bun run test
mise exec -- bun run test:tui
```

Then do these steps:

1. If the user can see the change on the board, drive the built binary in Rex with a `HOME` of its own, because one board runs for each database file. Put the pane output in the PR.
2. Give the PR and each commit a title of the form `<type>(<scope>): <subject>`. For a breaking change, put a `!` before the colon, for example `feat(cli)!: <subject>`, which makes the next release a major release. CI checks the PR title.

## The checks

Run each check at the time in its row. Run all of them again before a PR.

| Command | What it checks | When to run it |
|---|---|---|
| `bun run lint` | The types, oxlint, and knip. It also fails on each word under "Words to avoid" in `GLOSSARY.md`. Then `scripts/check-slop.ts` runs the anti-slop rules on each TypeScript file that changed against `origin/main`. | After each change. |
| `bun run check:boundaries` | The rules of `docs/architecture-intent/boundaries.md`. | After you change an import. |
| `bun run check:architecture` | Module cycles, shallow modules, long files, and wide folders. The rules are in `docs/architecture-intent/structure.md`. | After you add, move, or split a file, or change an import. |
| `bun run test` | The tests outside `tests/tui`. | After each change. |
| `bun run test:tui` | The built binary in a headless terminal. | After a change that the user can see on the board. |

`scripts/architecture-allowlist.json` holds each known finding of `check:architecture`, with its size and its reason. An import circle has no size. The check fails on a finding that is not in the list. It also fails on an entry that matches no finding. It fails when a finding gets worse than the size of its entry. When a finding changes in another way, the check fails and gives the new size.

- If `check:architecture` reports a new finding, fix the design.
- If the fix makes the design worse, add the finding to the list with its size and a reason.
- If a known finding gets better, write the new size that the check gives.
- If you fix a known finding, remove its entry.

The anti-slop lint checks each whole file that changed. The message of each finding gives the reason and the fix.

- If the lint reports old code in a file that you changed, fix that code too.
- If `origin/main` is old, run `git fetch origin main` before `bun run lint`.

## Constraints

- Use Rex primitives and the built-in features of each harness. Do not build a harness feature in Lander.
- Use one Rex tab for each agent, and one for the board.
- Only the adapter of a harness imports that harness. `bun run check:boundaries` enforces this rule.
- The core, the board, and telemetry never branch on the name of a harness (`ARCH-HARNESS-016`, `ARCH-CONFIGURATION-004`).
- No code parses free text to find state.
- Each poll is idempotent.
- `GLOSSARY.md` defines the words of the product. Code and docs use them with one meaning.
- Each feature has tests. The stage function has property tests.
- Maximize elegance. Do not minimize churn. If the design is wrong, fix the design, however large the refactor. Do not patch around it.
- `docs/elegance.md` is the rubric of each architecture audit.
- `docs/product-intent` and `docs/architecture-intent` hold the rules of Lander, each with a stable ID.
- Each value has one source of truth. Add no status field and no second store.
- Parse data from GitHub, Linear, Rex, and a harness one time, at the boundary, into typed shapes. Be strict inside.
- The first prompt of each agent tells it to split the work into as many parallel parts as possible. Lander states no rule about when an agent uses subagents (`PROD-AGENT-003`, `PROD-AGENT-005`).
- Add no code for a state that only a test can create.
- A moved module leaves no re-export and no shim.

## A PR that the user rejects

1. It keeps state in a file or a log, or it reads state out of text.
2. It stores a stage, or it lets an agent set a stage. Only a signal from GitHub or Linear moves an Issue or request.
3. It marks an Issue or request landed before QA passes on the last rung of its Repo (`PROD-QA-012`).
4. It has code outside an adapter that knows which harness runs (`ARCH-HARNESS-016`).
5. It builds a feature that the harness has, for example its own subagents.
6. It opens a Rex tab for a subagent (`PROD-AGENT-005`).
7. It posts AI slop in the name of the user, or it posts a review of the PR of another person before the yes of the user.
8. It reviews a PR that the user or an agent opened.
9. It adds code that no acceptance criterion of its Issue asks for.
10. It patches around a design fault.
