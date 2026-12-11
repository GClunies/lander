# Audit 1

This audit checks the code on `main` at commit `51cf97b` for slop and for poor architecture. The rubric is `docs/elegance.md` (E1 to E5) and the Brief in the readme of [GitHub Project 2](https://github.com/users/GClunies/projects/2). Each finding names its files, the rule that it breaks, and the fix.

Issue #9 merged the board at commit `cd8a325` during this audit. This PR merges that commit and keeps each fix. The rows of "The checks that Issue #10 names" were run again at the head of this PR. Audit 2 (Issue #21) audits the board.

## Method

- The `improve-codebase-architecture` skill. A subagent with a fresh context walked `src`, `scripts`, and `tests` with the words of the `codebase-design` skill, and it applied the deletion test to each suspect module. Each candidate was then checked again against the code. The skill asks the user to pick a candidate. This audit fixes each design fault instead, as Issue #10 requires.
- The `deslop` skill. It ran on the diff of this PR against `main`.
- The Checks of the Brief, and the probes that the findings name.
- The Constraints of the Brief about harnesses. Lander never reads or changes the configuration of a harness. Lander starts each harness with the exact command of the user, and it adds no permission flag. Lander states preferences and results, and never how the harness does the work.

## Findings

### A1. The rung names are in two files

`src/core/config/repo-file.ts` and `src/core/rows.ts` each had the list `["dev", "staging", "prod"]`. Both lists set the order of the climb. `repo-file.ts` checks the order of the rungs in `.lander.toml`, and `stage.ts` sorts the rungs with the list of `rows.ts`. A change to one list broke the agreement, and no check failed.

| | |
|---|---|
| Rule | E2. The same list is in two files. |
| Fix | `repo-file.ts` imports `rungNames` from `rows.ts`. |
| Status | Fixed in this PR. |

`src/core/schema.sql` also has the names in a `CHECK`. The user approved the schema, so this audit keeps it. The property test of `readPayloadRows` writes rungs from `rungNames` into SQLite, so a name that the `CHECK` does not allow fails that test.

### A2. `check:boundaries` prints one violation two or more times

`importsOf` in `scripts/sources.ts` made one `Import` for each entry of an export statement. oxc also gives an export entry with the module for `export { query }` of an imported name. So `export { query, tool } from "x"` gave two lines, and `import { query } from "x"; export { query };` gave two lines. The old tests used `toContain`, so they did not see the copies.

| | |
|---|---|
| Rule | E2. One fact, "this file uses this module", had more than one value. |
| Fix | `importsOf` gives one `Import` for each module that a file uses. The `Import` holds the names of all the statements, and `typeOnly` is true only when each use is a type. Each failure case in `tests/scripts/check-boundaries.test.ts` now requires exactly one line, and two new cases cover re-exports. |
| Status | Fixed in this PR. On the old `sources.ts`, the two new cases print 4 lines and 2 lines. |

### A3. `check-boundaries.ts` has a second list of the harness names

`scripts/check-boundaries.ts` listed `flywheel`, `claude`, and `openai`. `src/core/config/user-file.ts` has the same names. A new harness name in the config got no boundary rule, and no check failed.

| | |
|---|---|
| Rule | E2. The same list is in two files. |
| Fix | The script keeps only the package pattern of each harness, in an object that `satisfies Record<HarnessName, RegExp>`. `tsc` fails on a missing name and on an extra name. |
| Status | Fixed in this PR. |

### A4. `readPayloadRows` gives `undefined` for a payload that does not exist

Each payload ID comes from a `payload` row, and no code deletes a payload. Only the test "a payload that does not exist has no rows" made this state. Each caller had to check for `undefined`, and the two other tests of `readPayloadRows` did.

| | |
|---|---|
| Rule | E4. Code handles a state that only a test can create. |
| Fix | `readPayloadRows` in `src/core/rows.ts` gives `PayloadRows`. It throws for an ID with no row. The test of the state is removed. |
| Status | Fixed in this PR. |

### A5. `ConfigError` has fields that no code needs

`ConfigError` in `src/core/config/field.ts` had the fields `file`, `key`, and `form`. No code read `form`. Only `tests/config.test.ts` read `file` and `key`, to check the message that the constructor makes. PROD-CONFIGURATION-003 needs only the message, and `src/cli/main.ts` prints only the message.

| | |
|---|---|
| Rule | E5. A field has no caller. |
| Fix | `ConfigError` keeps only its message. The tests compare the full message. |
| Status | Fixed in this PR. |

### A6. The contract takes brand types that no parser makes

`start`, `resume`, and `ask` in `src/harness/contract.ts` take an `AbsolutePath`, and `start` takes a `SkillName`. `src/core/config/user-file.ts` parses the folder of each Repo and each skill, but it gives a `string`. `SkillName` is not exported. So the code that connects the config to `start` (Issue #14) must cast, and `tests/harness/fake.test.ts` casts already.

| | |
|---|---|
| Rule | E3. Data is parsed one time, at the boundary, into a typed shape. |
| Fix | Define the two brands in core, make the config parser give them, and import them in `contract.ts`. Core cannot import the harness layer (ARCH-BOUNDARIES-003), so the brands move. |
| Status | Open. The agent of Issue #8 changes `contract.ts` now. This PR does not change that file, so that the file has one writer. |

### A7. The contract has no command, and no check stops a write to a harness folder

Issue #5 has two criteria that `main` does not meet. `start` does not take the `command` of the harness, and no check or test fails when code writes to a configuration folder of a harness. `resume` and `ask` also need the command, because the Brief says that Lander starts each harness with the exact command of the user.

| | |
|---|---|
| Rule | The Brief, Hands-off operation and Constraints. |
| Fix | `start`, `resume`, and `ask` take the command as a value, and a check fails on a write to a configuration folder of a harness. |
| Status | Open. The contract PR of Issue #8 makes this change. |

### A8. The harness spike names tool flags for `ask`

`docs/harness-spike.md` proposes these commands for `ask` in its table of the contract: `--disable-tool write` for Flywheel, `--tools Read,Grep,Glob` for Claude, and `-s read-only` for Codex. The note "ask, read-only" plans the same flags. The Brief now says that the user makes the chat command read-only, and that the adapter adds no permission flag. The evidence rows of E13 record what the spike ran, so they stay.

| | |
|---|---|
| Rule | The Brief, Constraints. Lander adds no permission flag. |
| Fix | The table of the contract and the note say that `ask` runs the chat command of the user as written. |
| Status | Open. The contract PR of Issue #8 owns the record of the contract. |

### A9. The spike reads a folder of a harness

`spikes/shared-chat.ts` and `spikes/codex-queue.ts` read `~/.codex/session_index.jsonl`. `docs/harness-spike.md` says that the spike made the test skill `spike-ok` in `$PROJ/.claude/skills` and `$PROJ/.flywheel/skills` of a scratch project. The spike is not part of Lander. `knip` ignores `spikes`, the checks scan only `src`, `scripts`, and `tests`, and the binary does not include it.

| | |
|---|---|
| Rule | The Brief, Constraints. Lander never reads or changes the configuration of a harness. |
| Fix | None for the spike. The new check of A7 scans the code of Lander, and `spikes` stays outside it. |
| Status | No change. |

### A10. The QA text names a probe, and the Brief says that Lander states no rule about subagents

The doc comments of `src/core/config/kinds/qa/*.ts`, the table of `qa` kinds in `docs/configuration.md`, and PROD-CONFIGURATION-005 say "the QA probe". The section "Rungs and QA" of the Brief says "the probe loads the QA skill". The Constraints of the Brief say "Lander states no rule about when a mission uses subagents" and "never how the harness must do the work". No code sends this text to a mission yet.

| | |
|---|---|
| Rule | The Brief, Constraints. Lander states preferences and results. |
| Fix | None in this PR. The text follows the Brief. Which rule wins is a question for the user, before Issue #22 writes the QA prompt. |
| Status | Open question. |

### A11. "live" has two meanings

The `live` part of a rung is the proof that a commit is on the rung. The stage `live` in `src/core/stage.ts` means that QA passed on a rung and that the next rung waits. A payload in the stage `qa` is live on its rung in the first meaning, and its reason says "live on dev".

| | |
|---|---|
| Rule | None. The rule of one meaning covers the words of `GLOSSARY.md`, and "live" is not one of them. |
| Fix | None in this PR. The Brief and Issue #3 name the stage "live on a rung", and the user approved the stages in `docs/data-model.md`. A new name is a choice for the user. |
| Status | Open question. |

## Suspects that are not findings

- `src/core/config/user-file.ts` holds the harness names in core. ARCH-HARNESS-017 and ARCH-CONFIGURATION-004 put them there as data. PROD-CONFIGURATION-003 needs the list when Lander parses the file, and ARCH-BOUNDARIES-003 does not let core read the registry. No code branches on a name.
- `scripts/build.ts` replaces the kinds module in the binary. A compiled binary has no folder to scan, and ARCH-CONFIGURATION-003 lets no other code list the kinds. A probe with Bun 1.3.12 showed that `import.meta.glob` is `undefined`, and that a compiled binary fails on ``import(`./k/${name}.ts`)`` with "Cannot find module". The test "a new kind is one new module, with no other change" in `tests/tui/config.test.ts` proves the path of the binary.
- `scripts/check-architecture.ts` and `scripts/check-boundaries.ts` repeat the statements of their rules in their messages. The intent file owns the rule. The script must hold the limits to enforce them, so a parse of the intent file still leaves the limits in two places.
- `src/harness/registry.ts` is a `Map` and a throw. ARCH-HARNESS-015 and ARCH-HARNESS-016 ask for it. A user can reach the throw today with `harness = "openai"`, because no OpenAI adapter exists. Look at it again when the three adapters exist.
- The `as` casts in `field.ts`, `repo-file.ts`, and `user-file.ts` are in the parser. Each one puts back a type that a generic loses. No cast acts on data after the parse.
- `.fields`, `.item`, `.keys`, and `.options` of a field have a reader: the test of `docs/configuration.md` in `tests/config.test.ts`, as ARCH-CONFIGURATION-002 asks.
- `recordSignal`, `readPayloadRows`, `stage`, and `openDatabase` have no caller in `src` yet. Issue #3 made them for telemetry and the board, and ARCH-DATA-MODEL-004 and ARCH-DATA-MODEL-006 need them.
- `tests/harness/contract.ts` asks each adapter for "a folder that the harness trusts". The suite does not change the trust list. The user trusts the folder.

## The checks that Issue #10 names

| Check | Result | Evidence |
|---|---|---|
| State outside SQLite | None | `rg "Bun\.write\|writeFile\|appendFile\|mkdir\|localStorage" src` finds only `mkdirSync` in `openUserDatabase`, which makes the folder of the SQLite file. |
| A stored stage | None | `rg -i "stage\|status" src/core/schema.sql` finds nothing. `stage` in `src/core/stage.ts` is pure. |
| Code that knows a harness outside its adapter | A3 | `rg "flywheel\|claude\|openai" src --type ts` finds only `src/core/config/user-file.ts`. |
| A shallow module | None | The deletion test keeps each module. See the registry above. |
| Code for a state that only a test can create | A4 | |
| Code that no criterion needs | A5 | |
| A shim or a re-export | None | `rg "^export .* from\|^export \*" src scripts tests` finds nothing. |
| A term that breaks `GLOSSARY.md` | None | `bun run lint` passes its terminology check. See A11 for a word outside `GLOSSARY.md`. |
| The allowlist of `check:architecture` | No entry | `scripts/architecture-allowlist.json` is `[]`. |
