# Agent rules for Lander

Lander is a terminal program that plans and executes software work with agents. These rules come from the Brief in the readme of [GitHub Project 2](https://github.com/users/GClunies/projects/2). Read the Brief before you build an Issue. Its Decisions are binding.

## Before a change

- Load the `pstack:poteto-mode` skill before you start an Issue.
- Build an Issue only after each Issue that blocks it has merged.
- Read `GLOSSARY.md`. Use each word of it with its one meaning.
- Read the files of `docs/product-intent` and `docs/architecture-intent` that your change touches. A conflict with a rule is a bug. A behavior that no rule covers is a question for the user.

## Before a PR

Run these commands. Each one must pass. CI runs the same commands on macOS.

```sh
bun install --frozen-lockfile
bun run lint
bun run check:boundaries
bun run check:architecture
bun run test
bun run test:tui
```

Then do these steps:

1. Run the `deslop` skill on your change.
2. If the user can see the change on the board, drive the built binary in Rex. Put the pane output in the PR.
3. Give the PR and each commit a title of the form `<type>(<scope>): <subject>`. CI checks the PR title.
4. Open one PR for each Issue.

## Constraints

- Use Rex primitives and the built-in features of each harness. Do not build a harness feature in Lander.
- Use one Rex tab for each mission, and one for the board. The user must do more work with fewer tabs than with lineup.
- Only the adapter of a harness imports that harness. `bun run check:boundaries` enforces this rule.
- The core, the board, and telemetry never branch on the name of a harness.
- No code parses free text to find state.
- Each poll is idempotent.
- `GLOSSARY.md` defines the words of the product. Code and docs use them with one meaning.
- Each feature has tests. The stage function has property tests.
- Maximize elegance. Do not minimize churn. If the design is wrong, fix the design, however large the refactor. Do not patch around it.
- `docs/elegance.md` is the rubric of each architecture audit.
- `docs/product-intent` and `docs/architecture-intent` hold the rules of Lander, each with a stable ID.
- Each value has one source of truth. Add no status field and no second store.
- Parse data from GitHub, Linear, Rex, and a harness one time, at the boundary, into typed shapes. Be strict inside.
- The first prompt of each mission tells it to split the work into as many parallel parts as possible. Lander states no rule about when a mission uses subagents.
- Add no code for a state that only a test can create.
- A moved module leaves no re-export and no shim.
- Stop for the approval of the user on the PR of the spike, which freezes the harness contract, and on the PR of the data model, which freezes the schema.

## A PR that the user rejects

1. It keeps state in a file or a log, or it reads state out of text.
2. It stores a stage, or it lets an agent set a stage. Only a signal from GitHub or Linear moves a payload.
3. It marks a payload landed before QA passes on the last rung of its Repo.
4. It has code outside an adapter that knows which harness runs.
5. It builds a feature that the harness has, for example its own subagents.
6. It opens a Rex tab for a probe.
7. It posts AI slop in the name of the user, or it posts a review of the PR of another person before the yes of the user.
8. It reviews a PR that the user or a mission opened.
9. It adds code that no acceptance criterion of its Issue asks for.
10. It patches around a design fault.
