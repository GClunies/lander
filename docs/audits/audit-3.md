# Audit 3

This is the final audit of Issue #23. It checks the code on `main` at commit `f6047ab`, and the fix of this PR. The rubric is `docs/elegance.md` (E1 to E5) and the Brief in the readme of [GitHub Project 2](https://github.com/users/GClunies/projects/2).

Audit 2 is `docs/audits/audit-2.md`. It checked `2a6a4fd` and `f69bae9`. After it, one PR merged: #59 (QA) at `f6047ab`.

## Method

- The diff of #59 against E1 to E5 and the Constraints of the Brief.
- The checks of Audit 1 and Audit 2 again, on the head of this PR. The last section gives each command and its result.
- A trace of each item under "Done when" of the Brief through the code, for the runbooks of `docs/proof.md`. The trace found C1 to C4.
- The contract suites of the three adapters, and the six Checks of the Brief. `docs/proof.md` gives their output.

## New findings

### C1. The first prompt does not ask for the link that telemetry follows

Telemetry links a PR to its payload only through the closing link of GitHub or of Linear (`ARCH-TRACKER-004`). The first prompt did not say so. A PR with no closing link gets no `pull_request` row. Its payload stays at `working · no PR yet`, and the mission gets no signal of CI, reviews, or the merge. A Linear attachment of another kind, for example `links` or `contributes`, does not link the PR either.

| | |
|---|---|
| Rule | The Brief, Constraints: Lander states what done means. `ARCH-TRACKER-004`. |
| Fix | The first prompt for an Issue or a Project states the closing link as a result, with an example: `Closes #12` or `Closes DATA-12`. New rule `PROD-MISSION-025`. |
| Status | Fixed in this PR. The two prompt tests in `tests/telemetry/mission.test.ts` check the line. Without the line in `src/telemetry/prompt.ts`, the first test fails. |

### C2. A payload with no Issue never gets a PR

`lander mission start --repo <repo> "<text>"` starts a payload with no Issue (`PROD-MISSION-001`). Telemetry links a PR only through an Issue (`ARCH-TRACKER-004`). So the PR of such a payload gets no row. The payload stays at `working · no PR yet`, and its mission never ends (`PROD-MISSION-013`).

| | |
|---|---|
| Rule | The Brief: each payload has its own PR and its own climb. |
| Fix | Telemetry needs typed data that links the PR to the payload. The head branch of the PR, `lander/<name>`, is one choice. That changes `ARCH-TRACKER-004`. |
| Status | Open. A question for the user. |

### C3. The Brief and `PROD-QA-007` give the post of the QA evidence to different owners

The Brief, "Rungs and QA", says: "Lander posts the evidence to the Issue." `PROD-QA-007` and the first prompt tell the mission to post the evidence, with the writing skill for Issue text. Lander posts no evidence.

| | |
|---|---|
| Rule | The Brief, Decisions. A conflict with a rule is a bug. |
| Fix | The user changes the Brief or the rule. |
| Status | Open. A question for the user. |

### C4. The climb depends on two settings of the repository that the first prompt does not state

- The first prompt names no base branch for a change PR. `gh pr create` uses the default branch of the repository. In the Crexi data repo, a change PR must target `develop`.
- `gh pr merge --auto` leaves the merge method to the mission and to GitHub. The `branch` strategy of prod holds only when `main` contains the merge commit of the change PR. A squash or a rebase merge of the promotion PR puts other commits on `main`. Then prod never becomes live, and the payload stays at `live · QA passed on dev, waiting for prod`.

| | |
|---|---|
| Rule | The Brief, Merge: GitHub decides each merge. The Brief, Rungs and QA: a PR from `develop` to `main` promotes to prod. |
| Fix | Now the repository holds both settings. The default branch is `develop`, and a ruleset on `main` requires the merge method "Merge". The runbook of item 1 in `docs/proof.md` gives both steps. Whether the first prompt also states them as results is a choice for the user. |
| Status | Open. A question for the user. |

### C5. The help of the board does not fit in a terminal of 24 rows

`?` lists 23 keys under one heading, so the list has 24 lines. A terminal of 24 rows has 22 rows for the list, between the header and the footer. The last two lines draw over the footer. This capture is from a Rex pane of 80 columns and 24 rows:

```text
  -      make the chat box shorter
Press a keyytoeclosetthemhelp.of a ready PR, when its Repo asks for the yes
```

| | |
|---|---|
| Rule | `PROD-BOARD-020`: `?` lists each key of the board with its action. |
| Fix | The help scrolls, as the detail pane does, or it cuts the list to the rows of the screen. |
| Status | Open. `main` has this bug, and no criterion of Issue #23 asks for the fix. |

## The open findings of the earlier audits

| Finding | State on `f6047ab` | Evidence |
|---|---|---|
| A6. The contract takes brand types that no parser makes | Fixed | `src/harness/contract.ts` imports `AbsolutePath`, `Command`, and `SkillName` from `src/core/config/user-file.ts`, and the parser of the config gives them. |
| A7. The contract has no command, and no check stops a write to a harness folder | Fixed | `Launch` in `src/harness/contract.ts` holds the command (`ARCH-HARNESS-018`). `check:boundaries` enforces `ARCH-BOUNDARIES-004`. |
| A8. The harness spike names tool flags for `ask` | Fixed | The row "ask, read-only" of `docs/harness-spike.md` says that the adapter runs the chat command as written. |
| A9. The spike reads a folder of a harness | No change | `spikes` is outside the binary and outside the checks, as Audit 1 judged. |
| A10. The QA text names a probe | Fixed in the code and the docs (B9 of Audit 2) | The Brief, "Rungs and QA", still says "the probe loads the QA skill". Only the user changes the Brief. |
| A11. "live" has two meanings, and "ready" too (Audit 2) | Open. A question for the user. | Audit 2 recommends the stage names `mergeable` and `qa-passed`. The stages are in the approved data model. |
| B12. The tab columns of `mission` can be empty for a state that only a test makes | Open. It waits for the user. | The fix changes the approved schema (`ARCH-DATA-MODEL-005`). |
| B13. A start for an Issue can race an auto start for the same Issue | Open. It waits for the user. | The fix needs B12 or a new table. |
| Codex shows a trust dialog before a session ID exists (Audit 2) | Open. It waits for the user. | The fix changes the approved contract and the `CHECK` of migration 4. |
| A config menu change does not reach the board and telemetry that run (Audit 2) | Open. A question for the user. | In a scratch home, `chat.height_percent = 60` from the menu left the chat box of the board at 8 rows. After a restart, the box had 15 rows. |

## The allowlist of `check:architecture`

`scripts/architecture-allowlist.json` is `[]`. `bun run check:architecture` prints `Checked 158 files. 0 known findings, and no new findings.`

## The checks again

| Check | Result | Evidence |
|---|---|---|
| State outside SQLite | None | `rg "Bun\.write\|writeFile\|appendFile\|mkdir\|localStorage" src` finds the write of `config.toml` in `settings.ts`, the folder of the database, and the folder of the worktrees. |
| A stored stage | None | `rg -i "stage\|status" src/core/schema.sql` finds nothing. |
| Code that knows a harness outside its adapter | None | `rg -i "flywheel\|claude\|openai\|codex" src --type ts -g '!src/harness/**'` finds only `user-file.ts` and one doc comment in `doctor.ts`. |
| A shim or a re-export | None | `rg "^export .* from\|^export \*" src scripts tests` finds two functions with a parameter named `from`. |
| Lander reads or changes the configuration of a harness | None | `rg -e "\.claude" -e "\.codex" -e CODEX_HOME -e "\.flywheel" -e CLAUDE_CONFIG_DIR -e "settings\.json" src` finds nothing. |
| Lander adds a permission flag | None | A search for `--permission`, `--dangerously`, `--sandbox`, `--full-auto`, `--yolo`, `--tools`, `--disable-tool`, and `-s read-only` in `src` finds only the example command in a doc comment of `user-file.ts`. |
| `start` runs the command of the user as written | Yes | The three contract suites pass. `ARCH-HARNESS-018`. |
| A Rex tab for a probe | None | `rg "openTab\(" src` finds only `start` and `resume` of the three adapters. |
| Lander states how the harness must do the work | None | The lines of #59 state results: the QA report, the comment with the evidence, and the fix PR after a QA failure. The line of C1 states the closing link as a result. |
| Code that no criterion needs | None | `knip` in `bun run lint` finds no export with no caller. |
| A term that breaks `GLOSSARY.md` | None | `bun run lint` passes its terminology check. |

## Result

The audit has open findings: A11, B12, B13, C2, C3, C4, C5, and the two open judgments of Audit 2. Each one waits for a decision of the user, or, for C5, for an Issue that asks for the fix. So the criterion "a final audit against `docs/elegance.md` has no open finding" is not met yet.
