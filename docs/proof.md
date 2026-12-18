# Proof

This file holds the evidence for each item under "Done when" in the Brief, and for the other criteria of Issue #23. Each section gives the commands that ran, their output, and what is still open.

The evidence comes from commit `f6047ab` of `main` and from the branch of this PR. The run of item 3 used commit `a20746d`. The final audit is in `docs/audits/audit-3.md`.

## Summary

| Item | State |
|---|---|
| 1. A real Issue of the Crexi data repo goes from its start to a QA pass on prod, with Flywheel. | Open. It needs the user. The tests prove the climb with recorded GitHub data. The runbook is below. |
| 2. The contract suite passes for Flywheel, Claude, and OpenAI. | Proved on `f6047ab`. Flywheel: 8 pass, with the mission test. Claude: 7 pass. OpenAI: 7 pass. The Flywheel run passed again at the head of this PR. |
| 3. One Project with three Issues and one dependency runs in one mission tab. | Proved with Flywheel on `a20746d`, in the Repo of Lander. One mission tab ran the three payloads, and each PR merged after its mergeable fact. Not proved: the third Issue started 38 seconds before the merge signal of its blocker. See "What is open" in item 3. |
| 4. The review queue shows one PR, skips it on a key, and follows the priority rules. | Proved with the built binary against a public repository. |
| The final audit | Done. Open findings wait for the user. See the section "Final audit". |
| `README.md` | Done. Each command ran against a scratch home folder. |

## 1. A real Issue of the Crexi data repo, from its start to a QA pass on prod

### The evidence that exists

The tests drive the climb of the Crexi data repo with recorded GitHub data and the fake adapter. The second test lands a payload after a QA pass on each rung, and it closes the Issue one time.

```text
$ bun test tests/telemetry/rungs.test.ts tests/telemetry/qa.test.ts -t "Crexi data repo|a pass on each rung in order|a QA failure on staging"
bun test v1.3.12 (700fc117)

tests/telemetry/rungs.test.ts:
(pass) the Crexi data repo: a merge to develop is live on dev after the deploy workflow passes, a promotion PR to main opens, and its merge is live on prod [509.57ms]

tests/telemetry/qa.test.ts:
(pass) a pass on each rung in order moves the payload to the promotion of the next rung, and a pass on the last rung lands it and closes its Issue one time [552.48ms]
(pass) a QA failure on staging starts a fix PR for the same payload, and the merge of the fix starts the climb again at the first rung [633.14ms]

 3 pass
 7 filtered out
 0 fail
 39 expect() calls
Ran 3 tests across 2 files. [1.86s]
```

The proposed `.lander.toml` below loads with the loader of Lander. For an Issue of that Repo, the first prompt has these lines about the PR, the promotion, and the QA:

```text
Lander follows a PR only when GitHub or Linear links it to its Issue as a PR that closes the Issue. For example, write `Closes #12` or `Closes DATA-12` in the PR body.
After the merge, the merge commit climbs the rungs dev, prod. Lander tells you when it can go to a rung, and when it is live there. To promote it, the team prefers:
- prod: a promotion PR from `develop` to `main`. An open promotion PR carries each new commit of `develop`, so open no second one.
When the merge commit is live on a rung, Lander tells you. Then check the live change there. QA passes when the change meets each acceptance criterion of its Issue on the rung, with no failure and no warning. You choose how to run the QA. For QA, the team prefers:
- dev: no method, so choose how to check the change.
- prod: no method, so choose how to check the change.
```

### What is open

- The run itself. A mission cannot approve a promotion to prod, so the user takes part.
- The PR that adds `.lander.toml` to the Crexi data repo. The user opens it there.
- Findings C1, C3, and C4 of the final audit touch this run. C1 is fixed in this PR. C4 needs two settings of the repository, which steps 6 and 7 of the setup give.

### The setup

Do these steps one time.

1. Install Lander, as `README.md` says. Make sure that `lander` is on the PATH, because the mission runs `lander qa report`.
2. Write `~/.config/lander/config.toml`:

   ```toml
   # ~/.config/lander/config.toml
   [mission]
   harness = "flywheel"
   
   [harness.flywheel]
   command = "flywheel"
   
   [[repos]]
   path = "~/repos/data"
   github = ["crexi/data"]
   linear = ["DATA"]
   ```

3. Open a PR in the Crexi data repo that adds this `.lander.toml`. Replace `deploy.yml` with the file name of the workflow that deploys each branch. If the deploy is not a GitHub workflow, use the `deployment` or the `command` kind of `docs/configuration.md`.

   ```toml
   # .lander.toml of the Crexi data repo
   [[rungs]]
   name = "dev"
   live = [
     { kind = "branch", branch = "develop" },
     { kind = "workflow", workflow = "deploy.yml", branch = "develop" },
   ]
   promote = { kind = "none" }
   
   [[rungs]]
   name = "prod"
   live = [
     { kind = "branch", branch = "main" },
     { kind = "workflow", workflow = "deploy.yml", branch = "main" },
   ]
   promote = { kind = "pull_request", from = "develop", to = "main" }
   ```

4. Merge that PR to `develop`, and promote it to `main` in the usual way.
5. Check out `develop` in the main checkout, because each mission branch starts at the HEAD of the Repo:

   ```sh
   git -C ~/repos/data switch develop
   git -C ~/repos/data pull
   ```

6. Make GitHub merge each PR to `main` with a merge commit. The `branch` strategy of prod holds only when `main` contains the merge commit of the change PR. A squash or a rebase merge of the promotion PR puts other commits on `main`, so prod never becomes live. In GitHub, open Settings, then Rules, then Rulesets. Add a branch ruleset for `main` with "Require a pull request before merging", and set the allowed merge method to "Merge".
7. Make sure that a new PR targets `develop`. The first prompt does not name a base branch, so `gh pr create` uses the default branch. This command must print `develop`:

   ```sh
   gh repo view crexi/data --json defaultBranchRef --jq .defaultBranchRef.name
   ```

8. Choose one Linear Issue of the team `DATA`. Its acceptance criteria must be checkable on dev and on prod. No other Issue must block it.
9. In a Rex tab, run `lander telemetry`, and keep it running.
10. Run `lander doctor`. It must print `Lander finds no fault.`

### The run

Open the board in a second Rex tab. Before you start it, run `echo $REX_BLOCK` in that tab, and keep the value for the record. Then run `lander`.

`DATA-<n>` is the key of the Issue. `<pr>` is the number of the change PR, and `<promotion>` is the number of the promotion PR.

| Step | What you do | The line of the Issue shows | What causes it |
|---|---|---|---|
| 1 | Nothing. | `planned · no mission yet` | Telemetry reads the Issue from Linear. Signal: `DATA-<n> is open`. |
| 2 | Select the line, and press `shift+enter`. | `working · no PR yet`, and the status `working`. The footer shows `Mission <id> runs for DATA-<n>.` One new Rex tab runs Flywheel. | The start writes a `mission` row and a `payload` row. It is the only change that is not a signal. |
| 3 | Nothing. | ``CI · waiting for CI: check `<name>` is running`` | The mission opens a PR with `Closes DATA-<n>`. Linear attaches the PR with the link kind `closes`, and telemetry links it. Signals: `PR <pr> is open, with the head commit <sha>`, then ``check `<name>` is running on PR <pr>``. |
| 4 | Nothing. | `in review · waiting for an answer to <author>`, while a review thread waits | Signals: `<author> commented in a review thread on PR <pr>`. The mission answers each thread. |
| 5 | Nothing. | `mergeable · waiting for a review`, or `mergeable · approved by <login>` | Signals: ``check `<name>` passed on PR <pr>``, and the reviews. Telemetry delivers `PR <pr> is mergeable: CI passed, and each review thread has an answer`. The mission runs `gh pr merge --auto`. |
| 6 | Nothing. | `merged · waiting for dev` | GitHub merges the PR. Signal: `PR <pr> merged as <sha>`. |
| 7 | Nothing. | `QA · live on dev, waiting for the QA report` | `develop` contains the merge commit, and the deploy workflow on `develop` passed. Telemetry writes a `deployment` row. Signal: `the merge commit <sha> of PR <pr> is live on dev`. |
| 8 | Nothing. | `QA passed · QA passed on dev, waiting for prod` | The mission checks the change on dev, and runs `lander qa report DATA-<n> dev pass` with its evidence. Lander writes a `qa_run` row. Signal: `the merge commit <sha> of PR <pr> can go to prod`. |
| 9 | Nothing. | `QA passed · waiting for an approval of promotion PR <promotion>` | The mission opens the promotion PR from `develop` to `main`, or joins the open one. Signal: `promotion PR <promotion> to prod carries PR <pr>`. |
| 10 | Approve the promotion PR on GitHub. This approval is the yes of the gate `promote_prod`. | `QA passed · QA passed on dev, waiting for prod` | Signal: `<login> approved PR <promotion>`. When CI passes and each thread has an answer, telemetry delivers `PR <promotion> is mergeable`. The mission runs `gh pr merge --auto`. |
| 11 | Nothing. | `QA · live on prod, waiting for the QA report` | GitHub merges the promotion PR with a merge commit. `main` contains the merge commit, and the deploy workflow on `main` passed. Signal: `the merge commit <sha> of PR <pr> is live on prod`. |
| 12 | Nothing. | `landed · QA passed on prod`. Press `d` to show landed Issues. The mission shows no status, because it ended. | The mission runs `lander qa report DATA-<n> prod pass`. If Linear did not close the Issue, telemetry closes it. The Writes of the detail pane show `✓ done   state closed`. |

If the board shows `needs you`, the harness asks you something in the mission tab. Press `t` to go there. Lander never answers a trust dialog or a permission prompt.

### The record

Before step 2, start this loop in a split pane of the board tab. It writes the line of the Issue each time that the line changes. It removes the age at the end of the line, so the age alone writes nothing.

```sh
pattern='DATA-<n> '
board='<the REX_BLOCK of the board tab>'
last=''
while sleep 20; do
  lines=$(rex capture -b "$board" --trim | grep -E -- "$pattern" | sed -E 's/ +[^ ]+$//')
  if [ "$lines" != "$last" ]; then { date +%T; printf '%s\n' "$lines"; } | tee -a ~/lander-proof.log; last=$lines; fi
done
```

After step 12, write the signals of the payload, with their times:

```sh
sqlite3 ~/.local/share/lander/lander.db <<'SQL'
.parameter set :key 'DATA-<n>'
SELECT datetime(signal.observed_at / 1000, 'unixepoch', 'localtime') AS at, signal.fact
FROM signal
WHERE signal.issue_id = (SELECT id FROM issue WHERE key = :key)
  OR signal.pull_request_id IN (
    SELECT pull_request.id FROM pull_request JOIN payload ON payload.id = pull_request.payload_id JOIN issue ON issue.id = payload.issue_id WHERE issue.key = :key
    UNION
    SELECT promotion_payload.pull_request_id FROM promotion_payload JOIN payload ON payload.id = promotion_payload.payload_id JOIN issue ON issue.id = payload.issue_id WHERE issue.key = :key)
ORDER BY signal.id;
SQL
```

Put `~/lander-proof.log` and the output of the query in a comment on Issue #23.

## 2. The contract suite of each adapter

Each suite ran on `f6047ab`, before the change of this PR, in a tab of its own Rex session. The suites run the real harness of this Mac. They opened and closed their own mission tabs. After the runs, each session had only its shell tab. Then the three sessions closed.

The setup of each suite comes from the comments of `tests/integration`, and of PRs #42, #47, and #48:

- Flywheel needs no setup. `bun run test:flywheel` also runs `tests/integration/mission.test.ts`. Audit 2 changed that test, and it had not run since.
- Claude uses worktrees of `$TMPDIR/lander-claude-repo`, a repo that the user trusts in Claude.
- OpenAI needs `LANDER_OPENAI_REPO`, a Git repo that the user trusts in Codex. The run used a scratch repo that an earlier run of the suite used.

No run showed a trust dialog or a permission prompt. No run wrote to a configuration folder of a harness. No suite failed, so this PR changes no adapter.

This PR changes the first prompt (finding C1 of the final audit), and the mission test sends a first prompt. So `bun run test:flywheel` ran again at the head of this PR, in a new Rex session: 8 pass, 0 fail, at commit `07be5cd`. The output is below the other three.

```text
$ { git rev-parse --short HEAD; flywheel --version; bun run test:flywheel; echo EXIT=$?; } 2>&1
f6047ab
flywheel 0.1.5 (build 347c909707745d9dc67616c716d8f21e7235a9962e865a25fddf69baf66499ea)
$ bun test tests/integration/flywheel.test.ts tests/integration/mission.test.ts
bun test v1.3.12 (700fc117)

tests/integration/mission.test.ts:
(pass) a mission with Flywheel opens one tab, takes a signal while it is idle, and resumes in a new tab after its tab closes [21780.52ms]

tests/integration/flywheel.test.ts:
(pass) the flywheel adapter > start opens a session, and the session is idle after its first turn [9518.94ms]
(pass) the flywheel adapter > deliver gives a fact to an idle session, and the session takes it in one turn [21290.12ms]
(pass) the flywheel adapter > deliver gives a fact to a working session [17561.00ms]
(pass) the flywheel adapter > status ends when the program of the tab exits, and at once for a tab that is gone [11306.05ms]
(pass) the flywheel adapter > resume opens a new tab on the session, and the session takes a fact [23908.57ms]
(pass) the flywheel adapter > ask answers a question and changes no file of the work tree [10900.64ms]
(pass) the flywheel adapter > probes gives one of the facts that the contract allows [775.72ms]

 8 pass
 0 fail
 23 expect() calls
Ran 8 tests across 2 files. [117.74s]
EXIT=0
```

```text
$ { git rev-parse --short HEAD; claude --version; bun run test:claude; echo EXIT=$?; } 2>&1
f6047ab
2.1.332 (Claude Code)
$ bun test tests/integration/claude.test.ts
bun test v1.3.12 (700fc117)

tests/integration/claude.test.ts:
(pass) the claude adapter > start opens a session, and the session is idle after its first turn [21822.79ms]
(pass) the claude adapter > deliver gives a fact to an idle session, and the session takes it in one turn [20512.04ms]
(pass) the claude adapter > deliver gives a fact to a working session [25354.53ms]
(pass) the claude adapter > status ends when the program of the tab exits, and at once for a tab that is gone [20936.70ms]
(pass) the claude adapter > resume opens a new tab on the session, and the session takes a fact [32935.95ms]
(pass) the claude adapter > ask answers a question and changes no file of the work tree [17773.80ms]
(pass) the claude adapter > probes gives one of the facts that the contract allows [210.24ms]

 7 pass
 0 fail
 18 expect() calls
Ran 7 tests across 1 file. [139.76s]
EXIT=0
```

```text
$ { git rev-parse --short HEAD; codex --version; LANDER_OPENAI_REPO=<a repo that Codex trusts> bun run test:openai; echo EXIT=$?; } 2>&1
f6047ab
codex-cli 0.175.0
$ bun test tests/integration/openai.test.ts
bun test v1.3.12 (700fc117)

tests/integration/openai.test.ts:
(pass) the openai adapter > start opens a session, and the session is idle after its first turn [15720.65ms]
(pass) the openai adapter > deliver gives a fact to an idle session, and the session takes it in one turn [18168.20ms]
(pass) the openai adapter > deliver gives a fact to a working session [27017.84ms]
(pass) the openai adapter > status ends when the program of the tab exits, and at once for a tab that is gone [24083.21ms]
(pass) the openai adapter > resume opens a new tab on the session, and the session takes a fact [27662.22ms]
(pass) the openai adapter > ask answers a question and changes no file of the work tree [12248.73ms]
(pass) the openai adapter > probes gives one of the facts that the contract allows [4.74ms]

 7 pass
 0 fail
 18 expect() calls
Ran 7 tests across 1 file. [125.05s]
EXIT=0
```

```text
$ { git rev-parse --short HEAD; flywheel --version; bun run test:flywheel; echo EXIT=$?; } 2>&1
07be5cd
flywheel 0.1.5 (build 347c909707745d9dc67616c716d8f21e7235a9962e865a25fddf69baf66499ea)
$ bun test tests/integration/flywheel.test.ts tests/integration/mission.test.ts
bun test v1.3.12 (700fc117)

tests/integration/mission.test.ts:
(pass) a mission with Flywheel opens one tab, takes a signal while it is idle, and resumes in a new tab after its tab closes [14376.35ms]

tests/integration/flywheel.test.ts:
(pass) the flywheel adapter > start opens a session, and the session is idle after its first turn [10813.10ms]
(pass) the flywheel adapter > deliver gives a fact to an idle session, and the session takes it in one turn [11589.68ms]
(pass) the flywheel adapter > deliver gives a fact to a working session [12909.03ms]
(pass) the flywheel adapter > status ends when the program of the tab exits, and at once for a tab that is gone [9263.41ms]
(pass) the flywheel adapter > resume opens a new tab on the session, and the session takes a fact [14031.44ms]
(pass) the flywheel adapter > ask answers a question and changes no file of the work tree [8326.45ms]
(pass) the flywheel adapter > probes gives one of the facts that the contract allows [349.18ms]

 8 pass
 0 fail
 23 expect() calls
Ran 8 tests across 2 files. [81.80s]
EXIT=0
```

### What is open

Nothing for this item.

## 3. One Project with three Issues and one dependency in one mission tab

### The evidence that exists

These tests use the fake adapter, which passes the same contract suite. The second test counts each `start` and each `resume` of the contract, because only those open a tab. A Project of five Issues gets one `start` and no `resume`.

```text
$ bun test --preload @opentui/solid/preload tests/telemetry/mission.test.ts tests/tui/board-project.test.tsx -t "Project of three Issues with one dependency|Project of five Issues|asks for a yes with the count"
bun test v1.3.12 (700fc117)

tests/tui/board-project.test.tsx:
(pass) shift+enter on a Project line asks for a yes with the count of Issues, another key starts nothing, and y starts one mission that shows the stage of each payload [385.50ms]

tests/telemetry/mission.test.ts:
(pass) a Project of three Issues with one dependency: two payloads start at once, and the third starts after the merge signal of its blocker [289.95ms]
(pass) a Project of five Issues runs in one mission tab, from the start to the merge of its last payload, so Lander needs two tabs with the board [497.57ms]

 3 pass
 13 filtered out
 0 fail
 14 expect() calls
Ran 3 tests across 2 files. [2.01s]
```

### The run with Flywheel

The run used the home folder of the user, the binary of commit `a20746d`, and the Repo of Lander itself. It started at 17:10:34 and ended at 17:43:06 on 2026-12-10. Each time in this section is Pacific time.

#### The setup that ran

```sh
git -C ~/repos/gclunies/lander worktree add --detach <scratch>/proof3 origin/main   # a20746d
cd <scratch>/proof3 && bun install --frozen-lockfile && bun run build          # dist/lander, 79 MB
gh project create --owner GClunies --title "Lander proof"                       # Project 3
gh issue create --repo GClunies/lander --project "Lander proof" --title "Add the words gate and stage to GLOSSARY.md" --body-file issue-a.md                    # #63
gh issue create --repo GClunies/lander --project "Lander proof" --title "Add a Keys section to README.md with each key of the board" --body-file issue-b.md     # #64
gh issue create --repo GClunies/lander --project "Lander proof" --title "Link the Gates section of docs/configuration.md to the glossary" --blocked-by 63 --body-file issue-c.md   # #65
git -C ~/repos/gclunies/lander pull --ff-only                                   # Already up to date, main at a20746d
```

The Project is https://github.com/users/GClunies/projects/3. Its Issues are https://github.com/GClunies/lander/issues/63, https://github.com/GClunies/lander/issues/64, and https://github.com/GClunies/lander/issues/65. #65 is blocked by #63. Each Issue asks for a docs change in a different file: `GLOSSARY.md`, `README.md`, and `docs/configuration.md`.

`~/.config/lander/config.toml` did not exist before the run. The run wrote this file. The file holds the absolute path of the Repo folder. The gates have their defaults, so `start_project` is `ask` and `merge` is `auto`. The `.lander.toml` of the Repo declares `rungs = []`.

```toml
[mission]
harness = "flywheel"

[harness.flywheel]
command = "flywheel"

[[repos]]
path = "~/repos/gclunies/lander"
github = ["GClunies/lander"]
```

On GitHub, the Repo has auto-merge off (`allow_auto_merge` is `false`). `main` has no branch protection and no ruleset. CI gives each PR two checks, `title` and `checks`.

```text
$ lander doctor; echo DOCTOR_EXIT=$?      # before telemetry ran
Telemetry does not run. Repair: lander telemetry
DOCTOR_EXIT=1
$ lander doctor; echo DOCTOR_EXIT=$?      # after telemetry started in tab 1
Lander finds no fault.
DOCTOR_EXIT=0
```

The Rex session had its own name. Tab 1 ran telemetry, and tab 2 ran the board in 80 columns and 24 rows:

```sh
rex new lander-proof-3 -c ~/repos/gclunies/lander --window telemetry --json     # then, in the tab: lander telemetry
rex window new board -s <session> -c ~/repos/gclunies/lander --json             # then, in the tab: echo $REX_BLOCK; stty size; lander
```

A script outside Rex ran the loop of item 1 every 20 seconds, with `-s <session>`. When the lines of the Project changed, it wrote them, the full board, and the tabs of the session. It also wrote each new `signal` row. It opened no pane and no tab.

#### The board before the start

```text
Lander  4 Issues · 4 planned
▸ lander 4
    Lander · 0/1 landed
      #23  Proof: the four Done when items, with…  planned · no mission yet  now
    Lander proof · 0/3 landed
      #63  Add the words gate and stage to GLOSS…  planned · no mission yet  now
      #64  Add a Keys section to README.md with …  planned · no mission yet  now
      #65  Link the Gates section of docs/config…  planned · blocked by #63  now

── Chat ────────────────────────────────────────────────────────────────────────

  tab ask about the planned work
enter open · / filter · d show landed · ? all keys · q quit
```

#### The start

Three presses of `j` selected the Project line. `shift+enter` showed the question, and `y` started the mission at 17:10:34.

```text
Lander  4 Issues · 4 planned
  lander 4
    Lander · 0/1 landed
      #23  Proof: the four Done when items, with…  planned · no mission yet  now
▸   Lander proof · 0/3 landed
      #63  Add the words gate and stage to GLOSS…  planned · no mission yet  now
      #64  Add a Keys section to README.md with …  planned · no mission yet  now
      #65  Link the Gates section of docs/config…  planned · blocked by #63  now
...
Start one mission for 3 Issues of Lander proof in lander?  y yes · other key no
```

Six seconds after `y`:

```text
Lander  4 Issues · 2 planned · 2 working
  lander 4
    Lander · 0/1 landed
      #23  Proof: the four Done when items, with…  planned · no mission yet   1m
▸   Lander proof · 0/3 landed
      #63  Add the words gate and stage to GLOSS…  working · no PR yet        1m
      #64  Add a Keys section to README.md with …  working · no PR yet        1m
      #65  Link the Gates section of docs/config…  planned · blocked by #63   1m

── Chat ────────────────────────────────────────────────────────────────────────

  tab ask about the planned work
Mission 1 runs for Lander proof.
```

```text
$ sqlite3 ~/.local/share/lander/lander.db "SELECT mission.id, mission.start, mission.block, count(payload.id) AS payloads FROM mission JOIN payload ON payload.mission_id = mission.id GROUP BY mission.id"
1|manual|block:01a262a6-ed1b-7042-97b3-87d15886fce7|3
```

The folder of the mission was `~/.local/share/lander/worktrees/lander/lander-proof-mxiahl1c`, on the branch `lander/lander-proof-mxiahl1c`. The first prompt has the lines `Ready now: #63, #64.` and `Open no Rex tab for a subagent.`

#### The Rex tabs

```text
$ rex ls                    # after y; the 6 other sessions of the user are left out
LABEL                           ID
lander-proof-3                  61a261
$ rex window ls -s <session> --json | jq -r '.windows[] | "\(.window_id) \(.label)"'    # after y, and again after the last stage
window:01a262a5-9e61-782d-a3c8-6d45a52c4320 telemetry
window:01a262a5-d0a2-7399-af26-677bb4a61498 board
window:01a262a6-ed6e-70d6-bb13-6a2cfffdee55 Window fffdee55
```

The session had three tabs: telemetry, the board, and the one mission tab. The script read the tabs at each change of the board. A second check read them about every 30 seconds during the run. No read showed a fourth tab. Flywheel ran its probes inside its own TUI in the mission tab. It made a worktree for each Issue, and a probe opened each PR.

#### Each stage and its signal

| Board record | The lines show | Signals, at the time telemetry saw them |
|---|---|---|
| 17:10:11 | #63 and #64 `planned · no mission yet`. #65 `planned · blocked by #63`. | 17:09:25: `found the Project Lander proof`, `#63 is open`, `#64 is open`, `#65 is open`, `#63 blocks #65` |
| 17:10:51 | #63 and #64 `working · no PR yet`. #65 stays blocked. Each line shows `● working`. | None. The start wrote one `mission` row and three `payload` rows at 17:10:34. |
| 17:30:00 | #64 ``CI · waiting for CI: check `checks`…`` | 17:29:46 `PR 68 is open, with the head commit 1eee692`. 17:29:47 ``check `checks` is running on PR 68`` |
| 17:31:00 | #64 `mergeable · waiting for a review` | 17:30:50 ``check `checks` passed on PR 68``. 17:30:52 `PR 68 is mergeable: CI passed, and each review thread has an answer` |
| 17:35:22 | #64 `no QA rungs · merged, and the Repo …`. #63 ``CI · waiting for CI: check `checks`…`` | 17:35:02 `#64 is closed`, `PR 69 is open, with the head commit d0500e2`. 17:35:03 `PR 68 merged as 5f48842`. 17:35:06 ``check `checks` is running on PR 69`` |
| 17:36:23 | #63 `mergeable · waiting for a review` | 17:36:12 ``check `checks` passed on PR 69``. 17:36:13 `PR 69 is mergeable: CI passed, and each review thread has an answer` |
| 17:37:23 | #63 `no QA rungs · merged, and the Repo …`. #65 `working · no PR yet` | 17:37:14 `#63 is closed`. 17:37:17 `PR 69 merged as 0153007`, `#65 is ready, because no Issue blocks it now` |
| 17:40:45 | #65 ``CI · waiting for CI: check `checks`…`` | 17:40:32 `PR 70 is open, with the head commit daa8f78`. 17:40:39 ``check `checks` is running on PR 70`` |
| 17:42:06 | #65 `mergeable · waiting for a review` | 17:41:47 ``check `checks` passed on PR 70``. 17:41:48 `PR 70 is mergeable: CI passed, and each review thread has an answer` |
| 17:43:06 | #65 `no QA rungs · merged, and the Repo …`. No line shows a mission status. | 17:42:49 `#65 is closed`. 17:42:55 `PR 70 merged as 91e707c` |

The other records change only the status of the mission, `● working` or `○ idle`. GitHub merged PR 68 at 17:34:27, but its line showed `mergeable` until the signal of 17:35:03. So each stage moved on a signal only.

The board after the last stage:

```text
Lander  4 Issues · 1 planned · 3 no QA rungs
  lander 4
    Lander · 0/1 landed
      #23  Proof: the four Done when…  planned · no mission yet              33m
▸   Lander proof · 0/3 landed
      #63  Add the words gate and st…  no QA rungs · merged, and the Repo …   4m
      #64  Add a Keys section to REA…  no QA rungs · merged, and the Repo …   6m
      #65  Link the Gates section of…  no QA rungs · merged, and the Repo …  now

── Chat ────────────────────────────────────────────────────────────────────────

  tab ask about the planned work
Mission 1 runs for Lander proof.
```

The record of the script, `lander-proof.log`. The loop removes the last word of each line, so the Project line ends in `0/3` and the footer ends in `Lander`:

```text
== 17:10:11
    Lander proof · 0/3
      #63  Add the words gate and stage to GLOSS…  planned · no mission yet
      #64  Add a Keys section to README.md with …  planned · no mission yet
      #65  Link the Gates section of docs/config…  planned · blocked by #63
== 17:10:31
▸   Lander proof · 0/3
      #63  Add the words gate and stage to GLOSS…  planned · no mission yet
      #64  Add a Keys section to README.md with …  planned · no mission yet
      #65  Link the Gates section of docs/config…  planned · blocked by #63
== 17:10:51
▸   Lander proof · 0/3
      #63  Add the words gate and sta…  working · no PR yet       ● working
      #64  Add a Keys section to READ…  working · no PR yet       ● working
      #65  Link the Gates section of …  planned · blocked by #63  ● working
Mission 1 runs for Lander
== 17:30:00
▸   Lander proof · 0/3
      #63  Add the words …  working · no PR yet                   ● working
      #64  Add a Keys sec…  CI · waiting for CI: check `checks`…  ● working
      #65  Link the Gates…  planned · blocked by #63              ● working
Mission 1 runs for Lander
== 17:31:00
▸   Lander proof · 0/3
      #63  Add the words gate…  working · no PR yet               ● working
      #64  Add a Keys section…  mergeable · waiting for a review  ● working
      #65  Link the Gates sec…  planned · blocked by #63          ● working
Mission 1 runs for Lander
== 17:35:02
▸   Lander proof · 0/3
      #63  Add the words gate an…  working · no PR yet               ○ idle
      #64  Add a Keys section to…  mergeable · waiting for a review  ○ idle
      #65  Link the Gates sectio…  planned · blocked by #63          ○ idle
Mission 1 runs for Lander
== 17:35:22
▸   Lander proof · 0/3
      #63  Add the words gat…  CI · waiting for CI: check `checks`…  ○ idle
      #64  Add a Keys sectio…  no QA rungs · merged, and the Repo …  ○ idle
      #65  Link the Gates se…  planned · blocked by #63              ○ idle
Mission 1 runs for Lander
== 17:36:23
▸   Lander proof · 0/3
      #63  Add the words …  mergeable · waiting for a review      ● working
      #64  Add a Keys sec…  no QA rungs · merged, and the Repo …  ● working
      #65  Link the Gates…  planned · blocked by #63              ● working
Mission 1 runs for Lander
== 17:37:23
▸   Lander proof · 0/3
      #63  Add the words …  no QA rungs · merged, and the Repo …  ● working
      #64  Add a Keys sec…  no QA rungs · merged, and the Repo …  ● working
      #65  Link the Gates…  working · no PR yet                   ● working
Mission 1 runs for Lander
== 17:40:45
▸   Lander proof · 0/3
      #63  Add the words gat…  no QA rungs · merged, and the Repo …  ○ idle
      #64  Add a Keys sectio…  no QA rungs · merged, and the Repo …  ○ idle
      #65  Link the Gates se…  CI · waiting for CI: check `checks`…  ○ idle
Mission 1 runs for Lander
== 17:42:06
▸   Lander proof · 0/3
      #63  Add the words …  no QA rungs · merged, and the Repo …  ● working
      #64  Add a Keys sec…  no QA rungs · merged, and the Repo …  ● working
      #65  Link the Gates…  mergeable · waiting for a review      ● working
Mission 1 runs for Lander
== 17:42:26
▸   Lander proof · 0/3
      #63  Add the words gat…  no QA rungs · merged, and the Repo …  ○ idle
      #64  Add a Keys sectio…  no QA rungs · merged, and the Repo …  ○ idle
      #65  Link the Gates se…  mergeable · waiting for a review      ○ idle
Mission 1 runs for Lander
== 17:43:06
▸   Lander proof · 0/3
      #63  Add the words gate and st…  no QA rungs · merged, and the Repo …
      #64  Add a Keys section to REA…  no QA rungs · merged, and the Repo …
      #65  Link the Gates section of…  no QA rungs · merged, and the Repo …
Mission 1 runs for Lander
```

#### The merges

| PR | Issue | The mergeable fact in the chat | The command of the mission | GitHub merged |
|---|---|---|---|---|
| https://github.com/GClunies/lander/pull/68 | #64 | 17:34:21 | 17:34:23 `gh pr merge 68 --auto --squash --delete-branch` | 17:34:27 |
| https://github.com/GClunies/lander/pull/69 | #63 | 17:36:14 | 17:36:17 `gh pr merge 69 --auto --squash --delete-branch` | 17:36:20 |
| https://github.com/GClunies/lander/pull/70 | #65 | 17:41:49 | 17:41:51 `gh pr merge 70 --auto --squash --delete-branch` | 17:41:55 |

Each PR body has `Closes #<n>`, and GitHub lists the Issue as closed by the PR. After each command, `gh pr view` printed the state `MERGED`, and for PR 68 also `"auto":null`. Auto-merge is off in this Repo, and `main` has no required check. So `gh pr merge --auto` merged each PR at once, after CI passed. The timeline of PR 68 has no `auto_merge_enabled` event. The times of the chat and of the commands come from `flywheel events search --json` in the folder of the mission. The Flywheel adapter reads the same store.

#### The signals of each payload

The query of item 1, for each key:

```text
$ sqlite3 ~/.local/share/lander/lander.db < q63.sql      # .parameter set :key '#63'
2026-12-10 17:09:25  #63 is open
2026-12-10 17:35:02  PR 69 is open, with the head commit d0500e2
2026-12-10 17:35:06  check `title` passed on PR 69
2026-12-10 17:35:06  check `checks` is running on PR 69
2026-12-10 17:35:07  workflow `.github/workflows/ci.yml` is running on `docs/63-glossary-gate-stage` at d0500e2
2026-12-10 17:36:12  check `checks` passed on PR 69
2026-12-10 17:36:13  workflow `.github/workflows/ci.yml` passed on `docs/63-glossary-gate-stage` at d0500e2
2026-12-10 17:36:13  PR 69 is mergeable: CI passed, and each review thread has an answer
2026-12-10 17:37:14  #63 is closed
2026-12-10 17:37:17  PR 69 merged as 0153007
2026-12-10 17:37:19  workflow `.github/workflows/ci.yml` is running on `main` at 0153007
2026-12-10 17:38:25  workflow `.github/workflows/ci.yml` passed on `main` at 0153007
$ sqlite3 ~/.local/share/lander/lander.db < q64.sql      # .parameter set :key '#64'
2026-12-10 17:09:25  #64 is open
2026-12-10 17:29:46  PR 68 is open, with the head commit 1eee692
2026-12-10 17:29:47  check `title` passed on PR 68
2026-12-10 17:29:47  check `checks` is running on PR 68
2026-12-10 17:29:48  workflow `.github/workflows/ci.yml` is running on `docs/64-readme-keys` at 1eee692
2026-12-10 17:30:50  check `checks` passed on PR 68
2026-12-10 17:30:51  workflow `.github/workflows/ci.yml` passed on `docs/64-readme-keys` at 1eee692
2026-12-10 17:30:52  PR 68 is mergeable: CI passed, and each review thread has an answer
2026-12-10 17:35:02  #64 is closed
2026-12-10 17:35:03  PR 68 merged as 5f48842
2026-12-10 17:35:05  workflow `.github/workflows/ci.yml` is running on `main` at 5f48842
2026-12-10 17:36:10  workflow `.github/workflows/ci.yml` passed on `main` at 5f48842
$ sqlite3 ~/.local/share/lander/lander.db < q65.sql      # .parameter set :key '#65'
2026-12-10 17:09:25  #65 is open
2026-12-10 17:09:25  #63 blocks #65
2026-12-10 17:37:17  #65 is ready, because no Issue blocks it now
2026-12-10 17:40:32  PR 70 is open, with the head commit daa8f78
2026-12-10 17:40:39  check `title` passed on PR 70
2026-12-10 17:40:39  check `checks` is running on PR 70
2026-12-10 17:40:40  workflow `.github/workflows/ci.yml` is running on `docs/65-gates-glossary-link` at daa8f78
2026-12-10 17:41:47  check `checks` passed on PR 70
2026-12-10 17:41:48  workflow `.github/workflows/ci.yml` passed on `docs/65-gates-glossary-link` at daa8f78
2026-12-10 17:41:48  PR 70 is mergeable: CI passed, and each review thread has an answer
2026-12-10 17:42:49  #65 is closed
2026-12-10 17:42:55  PR 70 merged as 91e707c
2026-12-10 17:42:56  workflow `.github/workflows/ci.yml` passed on `main` at 91e707c
```

#### After the run

`q` stopped the board, and `ctrl+c` stopped telemetry after 37 minutes, with no warning. `rex kill <session>` closed the session, and its mission tab with it. Then `rex ls` showed no `lander-proof-3`, and no `lander` process ran. `config.toml`, `lander.db`, the Project, the Issues, and the branch `lander/lander-proof-mxiahl1c` with its worktree stay. Flywheel removed its worktrees for the three Issues and their local branches. `--delete-branch` removed the branches on GitHub.

On 2026-12-12, after the run, the user had the proof work removed: Issues #63, #64, and #65, the Project https://github.com/users/GClunies/projects/3, the rows of mission 1 and of its three payloads in `lander.db`, and the branch `lander/lander-proof-mxiahl1c` with its worktree. So the links to the Issues and the Project above no longer open, and the queries above find no rows. PRs 68, 69, and 70 and their merge commits stay, and the outputs above are the record of the run.

### What is open

The run proves the item: one Project of three Issues with one dependency ran in one mission tab with Flywheel. Each payload ended at `no QA rungs`, and the board showed each stage from signals only. These things failed or are not proved:

1. **The mission started #65 before the merge signal of #63.** The mission merged PR 69 itself, and `gh pr view 69` printed `MERGED` at 17:36:24. At 17:36:39, it ran `git worktree add -q -b docs/65-gates-glossary-link`. Telemetry wrote `PR 69 merged as 0153007` and `#65 is ready, because no Issue blocks it now` at 17:37:17. A probe opened PR 70 at 17:40:10. The ready fact came into the chat at 17:40:30. So #65 started after its blocker merged on GitHub, but 38 seconds before the merge signal. The line of #65 moved on the signal only. The first prompt says "Lander tells you when another payload is ready", but it does not tell the mission to wait for that fact. The merge rule of the first prompt has such a sentence. `AGENTS.md` says to build an Issue only after each Issue that blocks it has merged, and the mission obeyed that rule from its own read of GitHub. It is a question for the user whether the first prompt must ask the mission to wait for the ready fact.
2. **A fact waits for the end of the turn that the fact before it joined or started.** Two batches of signals waited more than 3 minutes. The cause is in `deliver` of `src/telemetry/supervise.ts`: it holds the lock `delivering` of the mission while it awaits `adapter.deliver`. The Flywheel adapter awaits `Chat.prompt` of `src/harness/flywheel/acp.ts`, which "resolves when Flywheel answers the prompt, at the end of the turn that took it". So no later signal goes out while that turn runs. But Flywheel takes a fact into a running turn: signals 8 to 11 came into the running turn at 17:29:49. A fix changes the design of the delivery, so this PR does not patch it.

   | Signals | Telemetry saw them | They came into the chat |
   |---|---|---|
   | 8 to 11, `PR 68 is open` | 17:29:46 to 17:29:48 | 17:29:49, in a running turn |
   | 12 to 14, `PR 68 is mergeable` | 17:30:50 to 17:30:52 | 17:34:21 |
   | 15 to 21, `PR 68 merged` | 17:35:02 to 17:35:07 | 17:35:08 |
   | 22 to 25, `PR 69 is mergeable` | 17:36:10 to 17:36:13 | 17:36:14, which started a turn |
   | 26 to 30, `#65 is ready` | 17:37:14 to 17:38:25 | 17:40:30, one second after that turn stopped at 17:40:29 |
   | 31 to 37, PR 70 | 17:40:32 to 17:41:48 | one second after each |

   Signals 38 to 40 came after each payload was in a final stage, so Lander delivered them to no mission.
3. **The run does not prove a merge by auto-merge or by a merge queue.** `gh pr merge --auto` merged each PR at once, because the Repo has no required check and auto-merge is off. GitHub decided each merge, but only CI and the merge state of the PR applied.
4. **The count of tabs comes from samples.** A tab that opened and closed between two reads is not in the record.

Other facts of the run:

- `lander` has no `--help` flag, so `lander --help` opens the board. Before `config.toml` existed, that command made an empty `lander.db`. Each of its tables had 0 rows before telemetry started.
- The shell of the mission used Bun 1.4.4, and the Repo pins 1.3.12. A test of `tests/settings.test.ts` failed with 1.4.4, so the mission ran the checks with `bunx bun@1.3.12`. The first PR opened 18 minutes after the start. A login shell in the Repo folder gives Bun 1.3.12 at `/opt/homebrew/bin/bun`.
- After the session closed, two `project-executor` processes of `flywheel serve`, started at 17:10:40, still ran. Flywheel owns them, not Lander.


### The setup

Do these steps one time. `<you>` is your GitHub login.

1. Install Lander, as `README.md` says.
2. Make a repository of your own, and clone it to `~/repos/lander-proof`. Turn on auto-merge for it:

   ```sh
   cd ~/repos
   gh repo create <you>/lander-proof --private --clone --add-readme
   gh repo edit <you>/lander-proof --enable-auto-merge
   ```

3. Add `.lander.toml` and a CI workflow to the default branch, and push them. `rungs = []` declares no deploy target, so a merged payload shows `no QA rungs`. The workflow gives each PR one check, `check`.

   ```sh
   cd ~/repos/lander-proof
   echo 'rungs = []' > .lander.toml
   mkdir -p .github/workflows
   printf '%s\n' 'name: CI' 'on: pull_request' 'jobs:' '  check:' '    runs-on: ubuntu-latest' '    steps:' '      - run: echo ok' > .github/workflows/ci.yml
   git add .lander.toml .github/workflows/ci.yml
   git commit -m "chore(lander): declare no rungs, and add CI"
   git push
   ```

4. Give `gh` the scope for Projects, and make the Project:

   ```sh
   gh auth refresh -s project
   gh project create --owner @me --title "Lander proof"
   ```

5. Make three Issues in the Project. The third Issue is blocked by the first one. `gh issue create` prints the URL of each Issue, and the number is at its end.

   ```sh
   gh issue create --repo <you>/lander-proof --project "Lander proof" --title "Add hello.txt" --body $'## Acceptance criteria\n\n- [ ] The file hello.txt holds the line hello.'
   gh issue create --repo <you>/lander-proof --project "Lander proof" --title "Add world.txt" --body $'## Acceptance criteria\n\n- [ ] The file world.txt holds the line world.'
   gh issue create --repo <you>/lander-proof --project "Lander proof" --title "Add both.txt" --blocked-by <the number of the first Issue> --body $'## Acceptance criteria\n\n- [ ] The file both.txt holds the lines of hello.txt and world.txt.'
   ```

6. Write `~/.config/lander/config.toml`. To use another harness, set `mission.harness` and its `command`, as `docs/configuration.md` says.

   ```toml
   # ~/.config/lander/config.toml
   [mission]
   harness = "flywheel"
   
   [harness.flywheel]
   command = "flywheel"
   
   [[repos]]
   path = "~/repos/lander-proof"
   github = ["<you>/lander-proof"]
   ```

7. In a Rex tab, run `lander telemetry`, and keep it running.
8. Run `lander doctor`. It must print `Lander finds no fault.`

### The run

Open the board in a second Rex tab of the same session. Run `echo $REX_BLOCK` first, and keep the value. Then run `lander`. In the table, #A, #B, and #C are the three Issues, and #C is blocked by #A.

| Step | What you do | The board shows | What causes it |
|---|---|---|---|
| 1 | Nothing. | The line `Lander proof · 0/3 landed`. #A and #B show `planned · no mission yet`. #C shows `planned · blocked by #A`. | Telemetry reads the Issues, the Project, and the blocked-by link. Signals: `found the Project Lander proof`, `#A is open`, `#B is open`, `#C is open`, and `#A blocks #C`. |
| 2 | Select the line of the Project, and press `shift+enter`. | The question `Start one mission for 3 Issues of Lander proof in lander-proof?` | The gate `start_project` is `ask` by default. |
| 3 | Press `y`. | The footer shows `Mission <id> runs for Lander proof.` #A and #B show `working · no PR yet`. #C still shows `planned · blocked by #A`. Each line shows the status of the one mission. One new Rex tab runs the harness, in the Rex session `<you>/lander-proof`. | The start writes one `mission` row and three `payload` rows. The first prompt names #A and #B as ready. |
| 4 | Nothing. | #A and #B show ``CI · waiting for CI: check `check` is running``, then `mergeable · waiting for a review`. | The mission opens one PR for each Issue, with `Closes #A` and `Closes #B`. Signals: `PR <n> is open, with the head commit <sha>`, and ``check `check` passed on PR <n>``. |
| 5 | Nothing. | #A and #B show `no QA rungs · merged, and the Repo has no QA rungs`. On 80 columns, the board cuts the text, for example `no QA rungs · merged, and the Repo …`. | Telemetry delivers `PR <n> is mergeable`, and the mission runs `gh pr merge --auto`. GitHub merges. Signals: `#<n> is closed`, and `PR <n> merged as <sha>`. |
| 6 | Nothing. | #C shows `working · no PR yet`, then the same stages as #A, up to `no QA rungs`. | The merge of the PR of #A writes the signal `#C is ready, because no Issue blocks it now`, and telemetry delivers it to the mission. |
| 7 | Nothing. | The mission shows no status, because each payload is in a final stage. The Project line still shows `0/3 landed`, because `no QA rungs` is not `landed`. | Each payload is merged in a Repo with no QA rungs. |

The board reads the database again after each commit of telemetry, and telemetry polls every 60 seconds. So a stage that lasts less than one poll, for example `mergeable` with no required review, can show for a short time only.

### The record

Before step 2, start the loop of item 1 in a split pane of the board tab, with the keys of the three Issues. Replace `<A>`, `<B>`, and `<C>` with their numbers, for example `'#(4|5|6) '`. If the loop runs outside the Rex session of the board, add `-s <session>` to `rex capture`.

```sh
pattern='#(<A>|<B>|<C>) '
board='<the REX_BLOCK of the board tab>'
last=''
while sleep 20; do
  lines=$(rex capture -b "$board" --trim | grep -E -- "$pattern" | sed -E 's/ +[^ ]+$//')
  if [ "$lines" != "$last" ]; then { date +%T; printf '%s\n' "$lines"; } | tee -a ~/lander-proof.log; last=$lines; fi
done
```

After step 7, write the Rex tabs of the session `<you>/lander-proof`, and the mission rows. Lander opens the tab in the first Rex session, in the order of `rex ls`, whose label is `<you>/lander-proof` with case ignored, so the commands give `-s` the ID of that session: `-s` with a label fails when two sessions have the label. The list of tabs must show the tab of the one mission, and no other tab that Lander opened.

```sh
session=$(rex ls --json | jq -r --arg label '<you>/lander-proof' 'first(.sessions[] | select((.label | ascii_downcase) == ($label | ascii_downcase)) | .session_id)')
rex window ls -s "$session" --json | jq -r '.windows[] | "\(.window_id) \(.label)"'
sqlite3 ~/.local/share/lander/lander.db "SELECT mission.id, mission.start, mission.block, count(payload.id) AS payloads FROM mission JOIN payload ON payload.mission_id = mission.id GROUP BY mission.id"
```

The query must give one row with three payloads. Run the query of item 1 for each of the three keys. Put `~/lander-proof.log` and the output in a comment on Issue #23.

## 4. The review queue

### The run

The built binary ran in a Rex session of its own, with a scratch home folder and this config. The config names one public repository, `tc39/proposal-temporal`. The scratch Repo folder holds only `.lander.toml` with `rungs = []`.

```toml
[review_queue]
rules = [
  { title = "^Polyfill" },
  { paths = ["docs/cookbook/**"] },
]

[[repos]]
path = "~/repos/temporal"
github = ["tc39/proposal-temporal"]
```

One tab ran `lander telemetry` until its first poll ended. Another tab ran `lander`. The token of `gh` came from the environment, so the scratch home needed no sign-in.

```sh
export HOME=<scratch home>
export GH_TOKEN=$(HOME=/Users/<me> gh auth token)
./dist/lander telemetry    # in the first tab
./dist/lander              # in the second tab
```

At the time of the run, the repository had 9 open PRs. Telemetry wrote 9 `review_candidate` rows. The queue holds 5 of them:

- Rule 1, `^Polyfill`, matches #3334 (opened 2026-10-23) and #3346 (opened 2026-12-08). The regular expression is case sensitive, so `polyfill: Give the gap case…` (#3343) does not match.
- Rule 2, `docs/cookbook/**`, matches #1367, #1370, and #2894, the PRs that change the cookbook.
- The other 4 PRs match no rule, and none asks the signed-in user for a review. So they stay out (`PROD-REVIEW-QUEUE-001`).

The first frame of the board, 80 columns by 24 rows:

```text
Lander  35 Issues · 35 planned
▸ Review queue 5  tc39/proposal-temporal#3334  Polyfill: Shrink…  sarankumar1325
  temporal 35
    No Project · 0/35 landed
      #107   integration with <input type="time"…  planned · no mission yet  now
      #141   Tracking issue for integration into…  planned · no mission yet  now
      #603   Cookbook example of locked-down Tem…  planned · no mission yet  now
      #605   Cookbook example of custom time zon…  planned · no mission yet  now
      #900   Should Temporal ship a TAI and/or G…  planned · no mission yet  now
      #923   Should we ping DBMS libraries to en…  planned · no mission yet  now
      #964   TypedArray interface                  planned · no mission yet  now
      #1840  How to use Temporal instances as Ma…  planned · no mission yet  now
      #1841  Recommended patterns for detecting …  planned · no mission yet  now
      #1844  Temporal quick reference              planned · no mission yet  now
      #2004  Cookbook: Parsing localized timesta…  planned · no mission yet  now
      #3075  Tracking issue for integration into…  planned · no mission yet  now
── Chat ────────────────────────────────────────────────────────────────────────





  tab ask about the planned work
⇧enter review · t tab · y post · s skip · ? all keys · q quit
```

The line of the queue and the footer after each press of `s`:

```text
At the start:
▸ Review queue 5  tc39/proposal-temporal#3334  Polyfill: Shrink…  sarankumar1325
⇧enter review · t tab · y post · s skip · ? all keys · q quit

After press 1 of s:
▸ Review queue 5  tc39/proposal-temporal#3346  Polyfill: take formatt…  Goldloli
Skipped tc39/proposal-temporal#3334. It goes to the end of the review queue.

After press 2 of s:
▸ Review queue 5  tc39/proposal-temporal#1367  cookbook: Add "Locked-d…  ptomato
Skipped tc39/proposal-temporal#3346. It goes to the end of the review queue.

After press 3 of s:
▸ Review queue 5  tc39/proposal-temporal#1370  Cookbook example for co…  ptomato
Skipped tc39/proposal-temporal#1367. It goes to the end of the review queue.

After press 4 of s:
▸ Review queue 5  tc39/proposal-temporal#2894  WIP: Cookbook example s…  ptomato
Skipped tc39/proposal-temporal#1370. It goes to the end of the review queue.

After press 5 of s:
▸ Review queue 5  tc39/proposal-temporal#3334  Polyfill: Shrink…  sarankumar1325
Skipped tc39/proposal-temporal#2894. It goes to the end of the review queue.
```

The line shows one PR at a time. Each `s` moves the PR on the line to the end of the queue, and the next PR loads. The order is rule 1 with the oldest PR first, then rule 2 with the oldest PR first. After the fifth skip, the PR of the first skip is first again, because skipped PRs keep the order of their skips.

The run started no review mission, so `shift+enter` and `y` were not pressed. Lander posted nothing to GitHub. Telemetry only reads for the review queue (`ARCH-REVIEW-QUEUE-007`). After the run, the session closed.

The tests of the queue also pass:

```text
$ bun test tests/core/review-queue.test.ts
$ bun test --preload @opentui/solid/preload tests/tui/board-review.test.tsx
bun test v1.3.12 (700fc117)

tests/core/review-queue.test.ts:
(pass) the rules give the order, a PR that matches no rule goes last, and a reviewed PR leaves unless GitHub asks again [8.24ms]
(pass) only_matching keeps out each PR that matches no rule, also a PR that asks the user for a review [2.36ms]
(pass) each PR of the queue has the Repo that names its GitHub repository, and a PR of a repository that no Repo names is not in the queue [3.27ms]
(pass) in one rule, the oldest PR goes first [4.11ms]
(pass) a skip moves the PR to the end of the queue, and each later skip goes after it [2.39ms]
(pass) the queue leaves out each PR of a mission [1.68ms]
(pass) the PR of a review mission stays first until the user skips it, so a new PR with a better rule does not take its place [4.20ms]
(pass) a review that starts after the skip of its PR keeps that PR first [3.38ms]
(pass) for any PRs and rules, the queue holds each asked or matching PR, and its order follows the first rule that matches [282.54ms]

 9 pass
 0 fail
 261 expect() calls
Ran 9 tests across 1 file. [359.00ms]
bun test v1.3.12 (700fc117)

tests/tui/board-review.test.tsx:
(pass) the board shows the count of the review queue and its PR, reviews it on shift+enter, gives the yes on y, and loads the next PR only after a finish or a skip [420.51ms]
(pass) with enabled = false, the board shows no review queue [135.39ms]

 2 pass
 0 fail
 13 expect() calls
Ran 2 tests across 1 file. [1332.00ms]
```

### What is open

Nothing for this item.

## Final audit

`docs/audits/audit-3.md` holds the final audit against `docs/elegance.md` and Audit 2. In summary:

- C1, a new finding, is fixed in this PR. The first prompt did not ask for the closing link that telemetry follows.
- B12 and B13 of Audit 2 are open. They wait for the user, because they change the approved schema.
- C2, C3, and C4 are new, and they are questions for the user.
- C5 is a bug that `main` already has. The help of the board does not fit in 24 rows.
- `scripts/architecture-allowlist.json` is `[]`.

So the criterion "a final audit has no open finding" is not met yet. Each open finding waits for a decision of the user.

## README

`README.md` states how to install Lander, how to configure it, how to start telemetry, how to run `lander doctor`, and how to start a mission.

Its commands ran against a scratch home folder, in a Rex session of their own. The config was the example of the README, with a Repo folder that holds `rungs = []`. `octocat/data` does not exist, so telemetry warns about it.

- The install: `bun install --frozen-lockfile` and `bun run build` ran in the worktree of this PR. `mkdir -p ~/.local/bin` and `ln -sf "$PWD/dist/lander" ~/.local/bin/lander` ran in the scratch home, and `command -v lander` printed the link.
- The config menu: `,`, then `j` six times, `enter`, the text `60`, and `enter` wrote `[chat]` with `height_percent = 60` to `config.toml`. The chat box of the board that ran stayed at 8 rows. After a restart, it had 15 rows. So the board reads `config.toml` when it starts.
- `git clone` did not run, because the build ran in this worktree. No command started a real mission, because that opens a harness. `tests/integration/mission.test.ts` starts a real mission with Flywheel, in item 2.

```text
$ lander doctor; echo DOCTOR_EXIT=$?; lander telemetry
Telemetry does not run. Repair: lander telemetry
DOCTOR_EXIT=1
Telemetry runs. It polls GitHub and Linear every 60 seconds.
warning: POST /graphql {"owner":"octocat","name":"data","after":null}: Could not resolve to a Repository with the name 'octocat/data'.

$ lander telemetry; echo EXIT=$?      # in a second tab
Telemetry runs already.
EXIT=0
$ lander doctor; echo DOCTOR_EXIT=$?
Lander finds no fault.
DOCTOR_EXIT=0
$ lander mission start '#14'; echo EXIT=$?
No Issue has the key or the URL #14.
EXIT=1
$ lander mission start https://github.com/octocat/data/issues/14; echo EXIT=$?
No Issue has the key or the URL https://github.com/octocat/data/issues/14.
EXIT=1
$ lander mission start --project "Billing"; echo EXIT=$?
No Project has the title or the URL Billing.
EXIT=1
$ lander mission plan '#14'; echo EXIT=$?
No Issue has the key or the URL #14, and no Project has the URL or the title #14.
EXIT=1
```
