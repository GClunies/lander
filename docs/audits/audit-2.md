# Audit 2

This audit checks the code on `main` at commit `2a6a4fd` for slop and for poor architecture. The rubric is `docs/elegance.md` (E1 to E5) and the Brief in the readme of [GitHub Project 2](https://github.com/users/GClunies/projects/2). Each finding names its files, the rule that it breaks, and the fix.

Issue #20 merged the rungs at commit `f69bae9` during this audit. This PR merges that commit and keeps each fix, and the checks below ran again at the head of this PR.

Audit 1 is `docs/audits/audit-1.md`. This audit checks the same points again. It also checks for a stage prompt in the mission code, a feature that copies the harness, a Rex tab for a probe, and each Constraint of the Brief about harnesses.

## Method

- The `improve-codebase-architecture` skill. A subagent with a fresh context walked `src`, `scripts`, and `tests` with the words of the `codebase-design` skill, and it applied the deletion test to each suspect module. It changed no file. Each of its 16 candidates was then checked again against the code. The skill writes an HTML report and asks the user to pick a candidate. This audit fixes each design fault instead, as Issue #21 requires, so it writes no report page.
- The `deslop` skill. It ran on the diff of this PR against `main`.
- The Checks of the Brief, and the probes and the tests that the findings name.
- The texts of the `comment` rows of the test missions, and the writing skill of Lander in `skills/lander-writing/SKILL.md`.

## Findings

### B1. A review mission gets no notification and no auto resume

`readMissions` in `src/core/mission.ts` gave only a mission with a payload that is not in a final stage, and a plan mission that runs. A review mission has neither. `src/board/board.tsx` added the review mission of the queue to the list by hand, so the board showed its status. `superviseMissions` in `src/telemetry/supervise.ts` watched only `readMissions`. So telemetry sent no notification when a review mission needed the user, and it did not resume a lost review mission.

| | |
|---|---|
| Rule | The Brief, Hands-off operation: Lander sends one notification for each mission that reports `blocked`, and it resumes each lost mission one time. E2: the list of the missions that run had two owners, `readMissions` and the board. |
| Fix | `readMissions(db, config)` gives each kind of mission that runs: a mission with a payload that is not in a final stage, a plan mission that runs, and the review mission of the PR on the line of the queue. A review closes the tab of the review before it, so no older review mission is in the list. The board watches only `readMissions`. New rules: `ARCH-MISSION-003`, `ARCH-REVIEW-QUEUE-008`, and `PROD-REVIEW-QUEUE-014`. |
| Status | Fixed in this PR. Two new tests in `tests/telemetry/review/mission.test.ts` fail on `main`: the review mission gets one notification and one resume, and the review before it gets neither. |

### B2. Two functions write a mission row with the same SQL

`recordReview` in `src/core/review-queue.ts` repeated the SQL of `insertMission` in `src/core/mission.ts`: the upsert of the `repo` row and the insert of the `mission` row. `recordMission` and `recordPlanMission` called `insertMission`.

| | |
|---|---|
| Rule | E2. The same code is in two files. |
| Fix | One `recordMission(db, tab, subject)` writes the `mission` row and the rows of its subject: the `payload` rows, the `plan` row, or the `review_mission` row. `recordPlanMission` and `recordReview` are removed. Rule `ARCH-MISSION-002`. |
| Status | Fixed in this PR. |

### B3. Three starts repeat the same steps in the same order

`startMission`, `startPlan`, and `startReview` each read the clock, ran `stopOnFaults`, read `mission.harness` and its settings, made the folder, called `start` of the harness with an optional skill, and wrote the rows. `stopOnFaults` and `worktree` were exports of `src/telemetry/mission.ts` only so that the other two starts could call them in that order.

| | |
|---|---|
| Rule | E1. A caller must call functions of a module in a fixed order to get a correct result. |
| Fix | `launch` in the new `src/telemetry/launch.ts` is the one start of each kind. Each kind gives its Repo, its folder, and a brief: the skill, the first prompt, and the subject. `stopOnFaults` and `worktree` are private to `launch.ts`. Rule `ARCH-MISSION-001`. |
| Status | Fixed in this PR. |

### B4. The question of the gate must come before the start, and the start reads the Project again

The gate `start_project` was only in `startQuestion`. `startMission` did not know the gate, so each caller had to call `startQuestion` first. Both functions read the Issues of the Project, so a new Issue that came between the question and the yes started with the others, and the count in the question was wrong.

| | |
|---|---|
| Rule | E1. A caller must call functions of a module in a fixed order to get a correct result. |
| Fix | `prepareMission` reads the target one time and gives the question and the start. The board and `lander mission start` ask the question, and then call `start`. `startQuestion` is removed. Rule `ARCH-MISSION-005`. |
| Status | Fixed in this PR. The test "the start of a Project starts the Issues that its question counted" covers it. |

### B5. The board and telemetry each keep a watch of the missions

`board.tsx` and `reconcile` in `supervise.ts` each kept a map of watches: each started a watch for a new mission or a new tab, and stopped the watch of a mission that left the list. The rule that a delivery needs a working or idle status was in `permits` in `supervise.ts`, and again in `approveDraft` in `board.tsx`.

| | |
|---|---|
| Rule | E2. The same mapping and the same rule are in two files. |
| Fix | `watchMissions` in `src/telemetry/mission.ts` is the one watch, and `permits` is the one rule. Rule `ARCH-MISSION-006`. |
| Status | Fixed in this PR. |

### B6. A manual start can race an auto start on `git worktree add`

`git worktree add` reads the folder of each other worktree of the repo, and it fails when another add writes one at the same time. PR #52 saw `fatal: failed to read .git/worktrees/21/commondir`, and made telemetry start one auto mission at a time. The board and `lander mission start` run in other processes, so a manual start could still race an auto start in the same repo.

| | |
|---|---|
| Rule | `PROD-HANDS-OFF-009`: Lander always starts a manual mission. The `.git` folder of one repo is one shared target of each process of Lander, so its writes need one lock. |
| Fix | Each add runs under `lockf -k` on a file in `~/.local/share/lander/worktrees`. The kernel holds the lock, and a process that stops releases it. The file holds no data. Rule `ARCH-MISSION-004`. Telemetry still starts one auto mission at a time, because a start writes the row that counts its slot only after its tab opens. |
| Status | Fixed in this PR. The test "two starts in one Repo never run git worktree add at the same time" uses a `git` that logs each add. With the lock, it logs `start, end, start, end`. With no lock, the same test logs `start, start, end, end` and fails. |

### B7. Values that two or three files define

| Value | Files | Fix |
|---|---|---|
| The line reader of a program | `readLines` in `src/harness/flywheel/acp.ts`, `lines` in `src/harness/lines.ts` | `acp.ts` uses `lines`. |
| The words of a CI state | `ciPhrases` in `src/telemetry/pull-request.ts`, `waitingWords` in `src/core/stage.ts`, `CiState` in both `rows.ts` and `pull-request.ts` | `src/core/rows.ts` owns `ciPhrases` and `CiState`. |
| The page info of a GraphQL connection | `review/poll.ts`, `tracker/github-issues.ts`, `tracker/linear-issues.ts` | `pageInfo` in `tracker/tracker.ts`. |
| The split of `owner/name` | `pull-request.ts`, `review/poll.ts`, `tracker/github-issues.ts` | `ownerAndName` in `github.ts`. |
| The shape of one poll | `Poll` in `pull-request.ts` and in `tracker/issues.ts` | `pull-request.ts` exports it. |
| The Tracker names | `Tracker` in `src/core/plan.ts`, `Tracker["name"]` in `tracker/tracker.ts` | `TrackerName` in `src/core/config/user-file.ts`. |
| The SQL that finds an Issue by its key or its URL | `findIssues` in `src/core/mission.ts`, `findPlanTargets` in `src/core/plan.ts` | `findPlanTargets` calls `findIssues`. `readPlans` moves to `mission.ts` with the other readers of missions, so the two files do not import each other. |

| | |
|---|---|
| Rule | E2. The same constant, list, or mapping is in two files. |
| Status | Fixed in this PR. |

### B8. `scripts/architecture-allowlist.json` had an entry for `tests/telemetry`

`tests/telemetry` held 17 source files and folders. The reason of the entry said that a folder for the fakes removes the finding. A probe of that move gave a new finding: `ARCH-STRUCTURE-002 tests/telemetry/fakes: The folder shows 12 functions to code outside it, and hides 1.` The cause was that `tests/telemetry` did not follow the folders of `src/telemetry`.

| | |
|---|---|
| Rule | `ARCH-STRUCTURE-004`. A folder holds at most 15 source files and folders. |
| Fix | The tests of `src/telemetry/tracker` and their fakes, `fake-linear.ts` and `before.ts`, are in `tests/telemetry/tracker`, as in `src`. `tests/telemetry` holds 14. The allowlist is `[]`. |
| Status | Fixed in this PR. |

### B9. The QA texts name a probe

The table of `qa` kinds and the key `qa_skill` in `docs/configuration.md`, the doc comments of `src/core/config/kinds/qa/*.ts`, and `PROD-CONFIGURATION-005` said "the QA probe" (Audit 1, A10). Issue #22 now says that the mission gets the `qa` part and that the harness chooses how to run the QA.

| | |
|---|---|
| Rule | The Brief, Constraints: Lander states no rule about when a mission uses subagents, and never how the harness must do the work. |
| Fix | The texts say that the mission gets the skill, the command, or the instructions, and that the harness chooses how to run the QA. |
| Status | Fixed in this PR. The section "Rungs and QA" of the Brief still says "the probe loads the QA skill". Only the user changes the Brief. |

### B10. `docs/harness-spike.md` has a row that the Brief now overrules

The fallback row "probes" said: "The prompt of the mission tells each probe to make its own git worktree." The Brief now says that Lander states no rule about subagents. The rows of the `ask` operation in the first table are evidence of the runs of E13, so they keep their tool flags. The proposed contract already says that `ask` runs the chat command of the user as written, and `docs/configuration.md` says that the user makes that command read-only.

| | |
|---|---|
| Rule | The Brief, Constraints. |
| Fix | The row says that a subagent gets a worktree when the agent asks for one, and that the harness decides. |
| Status | Fixed in this PR. |

### B11. No code writes `rung`, `deployment`, or `qa_run`

`rowsOf` in `src/core/rows.ts` reads the rungs of a payload from the `rung` table. Only tests write `rung`, `deployment`, and `qa_run` rows. So after its merge, a payload in a Repo whose `.lander.toml` declares rungs gets the stage `no-qa-rungs`. That stage is final, so its mission ends, and telemetry delivers no more signals to it.

| | |
|---|---|
| Rule | The Brief, "A PR I would reject", 3: no payload is final before QA passes on the last rung. E2: the rungs have two possible owners, `.lander.toml` and the `rung` table. |
| Fix | Issue #20 (Rungs) makes the rows from the `live` strategies, and Issue #22 (QA) writes `qa_run`. #20 must pick one owner of the rungs of a Repo. |
| Status | Fixed on `main` by Issue #20 at `f69bae9`: telemetry writes a `rung` row for each rung of `.lander.toml`, and a `deployment` row when each `live` strategy holds. `qa_run` waits for Issue #22. Until then a payload that is live on a rung stays in the stage `qa`, which is not final. |

### B12. The tab columns of `mission` can be empty for a state that only a test makes

Migration 4 added `session`, `block`, `folder`, and `started_at` to `mission` as columns that can be NULL, with a `CHECK` that all four agree. `readMissions` leaves out a mission with no tab. The first code that writes a `mission` row came with migration 4, so only tests make a mission with no tab.

| | |
|---|---|
| Rule | E4. Code handles a state that only a test can create. |
| Fix | A migration that makes the four columns NOT NULL. SQLite cannot change a column, so the migration rebuilds the `mission` table, which five tables reference. A probe with Bun 1.3.12 showed that the rebuild fails with `FOREIGN KEY constraint failed` while `openDatabase` runs each migration in a transaction with foreign keys on, so `openDatabase` must run each migration with foreign keys off and with `PRAGMA foreign_key_check` before the commit. The tests also use a mission with no tab to show the stage of a payload with no mission that runs. `tests/tui/board.test.ts` drives the built binary with missions of the harness `fake`. The binary has only the real adapters, so the board would watch a mission with a tab there through an adapter that does not exist, or through a real one that calls `rex`. That test must first draw the board in the test process with the fake adapter, as `tests/tui/board-mission.test.tsx` does. |
| Status | Open. The change needs the approval of the user (`ARCH-DATA-MODEL-005`), and it needs the change of the board test first. |

### B13. A start for an Issue can race an auto start for the same Issue

A manual start and an auto start of the same Issue can both see that the Issue has no mission. Each opens a tab, and the `UNIQUE` key of `payload.issue_id` refuses the second `payload` row after its tab opened. Only a key press at the same moment as an auto start makes this state.

| | |
|---|---|
| Rule | E4 does not apply: a person can make the state. The Brief: one Rex tab for each mission. |
| Fix | The start claims the payload in a row before it opens the tab. That needs a `mission` row with no tab, which B12 removes, or a new table. |
| Status | Open. A question for the user. |

## Judgments of the findings of the earlier PRs

### "ready" and "live" each have two meanings

"Ready" is the stage of a PR that waits only for its merge (`src/core/stage.ts`, `PROD-MERGE-001`), and a payload that no Issue blocks (`src/core/project.ts`, `PROD-PROJECT-MISSION-007`). "Live" is a part of a rung, the proof that a commit is on the rung, and the stage after a QA pass on a rung (Audit 1, A11). A payload in the stage `qa` is live on its rung in the first meaning, and its reason says so.

The Brief uses "ready" for Issues of a Project, and "live" for the part of a rung. It names neither stage. My recommendation: rename the stage `ready` to `mergeable`, and the stage `live` to `qa-passed`, next to `qa-failed`. A stage is in the approved data model, so this PR renames nothing. The user decides. Issue #20 made the second meaning stronger: telemetry now sends the fact "the merge commit abc1234 of PR 12 is live on dev" while the stage of the payload is `qa`, and the stage `live` comes only after the QA pass.

### Telemetry keeps the last status, the auto resume, and the notified stop in memory

The last status is the newest value of the status stream of the harness. The harness owns that value, and `status` gives it again after a restart. Lander stores no status (`ARCH-DATA-MODEL-003`). A row of a notified stop would be wrong after a restart: the harness gives no ID for a stop, and the mission can work and stop again while telemetry does not run. Such a row would hold back the notification of the new stop. So a second notification after a restart is the correct result. `PROD-MISSION-021` now says "while telemetry runs", as `PROD-MISSION-017` and `PROD-MISSION-023` say for the resume and for the auto start. A restart of telemetry is the way to try again after a resume or an auto start that failed.

This is not a fault against "SQLite is the one source of state". The values are the state of one run of telemetry, not facts of the work.

### Plan missions and review missions each mark a mission with a link table

One shape serves both: a mission has one subject, and each kind keeps its own facts in its own table, `plan` or `review_mission`. A `kind` column on `mission` would be a second source of the facts of the link rows. One table for both would need columns that can be NULL for each kind. The fault was in the code that reads the kinds, B1, and `Subject` in `src/core/mission.ts` now names the kinds in one type.

### Codex shows a trust dialog before a session ID exists

`start` of the OpenAI adapter waits for the thread of the tab, and Codex makes the thread only after the user answers its trust dialog (`ARCH-OPENAI-002`). Until then `start` gives no `Mission`, Lander writes no `mission` row, and the board shows no `needs you` for that tab. This breaks `PROD-MISSION-010` for a new folder with Codex.

My recommendation: `start` gives the Rex block when the tab opens, and the session ID when the harness has one, so `status` can read the block before the session exists. That changes the approved contract in `src/harness/contract.ts` and the `CHECK` of migration 4. This PR changes neither.

### A config menu change does not reach the board and telemetry that run

The board and telemetry load `config.toml` one time, at start, as `ARCH-CONFIGURATION-001` says. The config menu writes the file and shows the new value, as `PROD-CONFIG-MENU-009` says. The board and telemetry use the old value until they start again. No rule says when a change applies, so this is a question for the user.

## Suspects that are not findings

- `registry` in `src/harness/registry.ts` throws for a name with no adapter. Each name of the config has an adapter now. The throw names the cause when a new name of the config comes before its adapter, as `openai` did before Issue #13, so it is the check of a real step of the work.
- `missionOf` casts the session and the block of a row to their brands. It is the one place that reads them from SQLite. A brand in `MissionRow` moves the same cast into the generic of the query.
- The yes to a draft review is a fact that the board delivers, and no row (`PROD-REVIEW-QUEUE-009`). A delivery that fails shows its error in the footer, and the user presses `y` again.
- `defaultCommand` in `src/core/config/user-file.ts` maps each harness name to its program. It is data of the config, as `ARCH-CONFIGURATION-004` says. No code branches on it.
- `attempt` in `pull-request.ts` and in `tracker/issues.ts` catch other errors. One function needs a shared base class of the errors, which adds more than it removes.
- `writeRepo` in `tracker/issues.ts` gives the ID of the `repo` row, and `recordMission` writes the row in a subquery. They do different work.
- The ETag cache of `github.ts` is a cache of requests. GitHub owns the data.
- `recordSignal`, `withMergeGate`, and `noAsks`: Audit 1 and `ARCH-MERGE-001` cover them.
- The Flywheel adapter parses JSON with `isTable` at its seam, and `facts.ts` casts to the brand after the checks.

## The checks of Audit 1, again

| Check | Result | Evidence |
|---|---|---|
| State outside SQLite | None | `rg "Bun\.write\|writeFile\|appendFile\|mkdir\|localStorage" src` finds the write of `config.toml` in `settings.ts`, the folder of the database, and the folder of the worktrees. The lock file of B6 holds no data. |
| A stored stage | None | `rg -i "stage\|status" src/core/schema.sql` finds nothing. |
| Code that knows a harness outside its adapter | None | `rg -i "flywheel\|claude\|openai\|codex" src --type ts -g '!src/harness/**'` finds only `user-file.ts` and one doc comment in `doctor.ts`. |
| A shallow module | B3, B5 | The deletion test of `launch` and `watchMissions`: with no module, the steps come back in each caller. |
| Code for a state that only a test can create | B12 | |
| Code that no criterion needs | None | `knip` in `bun run lint` finds no export with no caller. |
| A shim or a re-export | None | `rg "^export .* from\|^export \*" src scripts tests` finds two functions with a parameter named `from`, and no re-export. |
| A term that breaks `GLOSSARY.md` | None | `bun run lint` passes its terminology check. "Ready" and "live" are not words of `GLOSSARY.md`. See the judgment above. |
| The allowlist of `check:architecture` | No entry | B8. |

## The new checks

| Check | Result | Evidence |
|---|---|---|
| A stage prompt in the mission code | None | Telemetry delivers each signal as a fact and its link. Each `fact` in `src/telemetry` and `src/core` states a change, for example "PR 12 merged as abc1234" or "#23 is ready, because no Issue blocks it now". The only other delivery is the yes of the user to a draft review (`PROD-REVIEW-QUEUE-009`). |
| A feature that copies the harness | None | Lander makes one worktree for each mission (`PROD-MISSION-002`), and the harness owns its subagents and their folders. |
| A Rex tab for a probe | None | `rg "openTab\(" src` finds only `start` and `resume` of the three adapters. The first prompt of a Project mission says "Open no Rex tab for a subagent." |
| Lander reads or changes the configuration of a harness | None | `rg -e "\.claude" -e "\.codex" -e CODEX_HOME -e "\.flywheel" -e CLAUDE_CONFIG_DIR -e "settings\.json" src` finds nothing. `check:boundaries` enforces `ARCH-BOUNDARIES-004`. |
| Lander adds a permission flag | None | The adapters add `--session-id`, `--resume`, `-C`, `resume`, and the first prompt. For `ask`, they add only the flags of `ARCH-CLAUDE-005`, `ARCH-FLYWHEEL-005`, and `ARCH-OPENAI-007`, which give one answer with no saved session. A search for `--permission`, `--dangerously`, `--sandbox`, `--full-auto`, `--yolo`, `--tools`, `--disable-tool`, and `-s read-only` finds only an example command in a doc comment. |
| Lander states how the harness must do the work | None | The first prompts state the payloads, what done means, the rules of the signals and the merge of the Brief, the guidance on parallel parts, and the skills that the user prefers. `gh pr merge --auto` is the merge of the Brief. "Execute the payloads one at a time" comes only from `probes` (`PROD-PROJECT-MISSION-009`). |

## The texts of the comment rows of the test missions

A `comment` row is a text of a mission when the account of the `gh` CLI wrote it after the start of the mission (`ARCH-MERGE-002`). The tests make these rows:

| Text | Where | Filler |
|---|---|---|
| The verification comment of PR 29 of GClunies/lander | `tests/telemetry/recordings/GClunies-lander-29.json`, in the test "a text that the account of the gh CLI wrote after the start of the mission is a text of the mission" | No. It gives each command, its exit code, and its output. Its first line, "Verification for the two commits.", is a title in the form of a sentence. |
| "The value is never null here." | A thread reply in `tests/tui/board-merge.test.tsx` and `tests/core/merge.test.ts` | No. It is one fact. It gives no reason, and the writing skill asks for the reason when the mission changes nothing. |
| "The PR adds the null check of the config." | A PR body in `tests/tui/board-merge.test.tsx` | No. |
| An empty body | The thread comments of the stage tests in `tests/core/fixtures.ts` | No text. |

The body of PR 29 is in the same recording. It is not a text of the test mission, because the PR opened before the mission started. It has one sentence of filler: "Tradeoffs lists each choice for you to judge, with the alternative I rejected." It states what the next section says. The writing skill of Lander forbids this: "no summary of what you will say".

`skills/lander-writing/SKILL.md` has no filler. Each rule is one instruction, and each kind of text gets one line.

## The Rex tabs of a Project of five Issues

A Project of five Issues needs two Rex tabs: the tab of the board and one mission tab. The test "a Project of five Issues runs in one mission tab, from the start to the merge of its last payload, so Lander needs two tabs with the board" in `tests/telemetry/mission.test.ts` proves the mission part with the fake adapter. The Project has five Issues and four blocked-by links. The test counts each `start` and each `resume` of the harness contract, because only those open a tab. Over three waves of merges, telemetry delivers each ready fact to the one mission, each payload gets to `no-qa-rungs`, and the count is one `start` and no `resume`. The board opens no tab: `openTab` has no caller outside the adapters, and the board runs in the tab where the user starts `lander`.
