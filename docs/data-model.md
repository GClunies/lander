# Data model

SQLite is the one source of state of Lander. `src/core/schema.sql` creates the tables. The file is a list of migrations. Each migration ends with the line that raises `PRAGMA user_version` to its number. `openDatabase` in `src/core/database.ts` runs each migration that the database does not have yet. A migration runs with the foreign keys off, so it can rebuild a table that other tables reference. It commits only when `PRAGMA foreign_key_check` finds no row that names a row that does not exist.

The database of the user is `~/.local/share/lander/lander.db`. The board and telemetry use the file at the same time, so a connection waits up to 5 seconds for a write of another connection to end.

- Each table is `STRICT`. Each column that holds the ID of another row is a foreign key.
- No column stores a stage. Each `state` and `result` column holds a fact from GitHub, Linear, or a QA report, and no other row gives it.
- Times are milliseconds since the Unix epoch, in UTC.
- The rungs of a Repo climb in the order dev, staging, prod. A Repo with no `rung` rows has no QA rungs.
- A `signal` row has a unique `source_id`, so a second write of the same signal changes nothing.
- The `delivery` row of a signal and a mission gives the state of that delivery. With no row, telemetry did not send the fact. With `finished = 0`, the send started and did not finish. With `finished = 1`, the harness has the fact. Telemetry writes the row with `finished = 0` before `deliver`, and sets `finished = 1` after `deliver` returns. A `deliver` that fails removes the rows that its send wrote, because the harness does not have the fact. When telemetry stops during the send, the row keeps `finished = 0`. Telemetry cannot know if the harness got the fact, so the next delivery sends the fact again with the mark of a repeat. A clean stop waits for each delivery that runs, so it leaves no row with `finished = 0`. Each delivery from before migration 12 has `finished = 1`, because telemetry wrote those rows after the harness had the fact.
- A `workflow_run` row and a `github_deployment` row are facts of a commit, not of a PR, because one commit can be in two PRs. Telemetry writes them for the head commit and the merge commit of each PR. A `deployment` row is different: it is the proof that a commit is live on a rung. Telemetry writes it only when each `live` strategy of the rung holds for the commit.
- Telemetry writes one `rung` row for each rung of the `.lander.toml` of each Repo of the config.
- A promotion PR has the role `promotion` and the rung that it promotes to. A `promotion_payload` row links it to each payload whose merge commit is in the commits of the PR.
- A change PR and a fix PR belong to a payload. Telemetry writes a PR as a fix PR when its payload has a merged PR already, for example after a QA failure.
- A `qa_run` row is the QA report of a mission for the merge commit that is live on a rung. `lander qa report` writes it only while the stage of the payload is QA on that rung, with one `evidence` row for each command that the QA ran. `qa_run.reported_at` is the time of the report. A QA pass starts the wait of the merge commit for the next rung, so telemetry counts the wait from this time. Migration 13 rebuilds the `qa_run` table for this column, because SQLite cannot add a column with no default and no null. Each report from before migration 13 has the time of the migration.
- While a merge commit waits for a rung, telemetry writes a signal with the source ID `wait:<rung ID>:<commit>:<n>` after each 30 minutes of the wait, where `n` counts the intervals. The wait for the first rung starts at the `observed_at` of the signal of the merge. The wait for each other rung starts at the `reported_at` of the QA pass on the rung before it. A promotion that waits for the yes of the user waits from the later of that time and the yes: the `said_at` of its `promote_yes` row, or the `submitted_at` of the first approval of a promotion PR to the rung that carries the payload. No column stores the wait: the rows give it.
- `signal.wait_rung_id` is the rung of the wait for a signal of a wait, and null for a signal of a change. The age on the board counts only the signals of a change, and the detail pane shows only the newest signal of each wait of a PR for a rung. Each signal from before migration 13 is a change.
- A signal with the source ID `closed:<tracker>:<ID of the Issue>` records that Lander closed the Issue of a landed payload, so Lander closes each Issue one time.
- A signal with the source ID `status:<tracker>:<ID of the Issue>:<ID of the rung>:<merge commit>` records that Lander set the `status` of the rung on the Issue, so Lander sets each status one time for a merge commit and a rung. A signal with the source ID `landed_status:<tracker>:<ID of the Issue>` records that Lander set the status "Done" on a GitHub Issue whose payload is landed.
- `mission.start` records how a mission started: `manual` with a key or with `lander mission start`, or `auto` with the label of `auto_start_label`. Each mission from before migration 3 is `manual`. `issue.labels` holds the labels of the Issue in its Tracker, as a JSON array of names.
- `mission.block` and `mission.folder` hold the `Tab` of the harness contract: the Rex tab and the worktree. `mission.session` holds the session of the harness. A start writes the tab when the tab opens, and it writes the session when the harness gives it, so `session` can have no value for a time. A start whose harness gives no session removes its rows, with each row that names them through a foreign key, for example a PR that telemetry linked to its payload and the facts of that PR. A resume puts the new tab in `block`. An auto mission with a tab and no session when telemetry starts is a start that a stop of telemetry interrupted, because only telemetry starts an auto mission. Telemetry closes its tab and removes its rows, so the auto start runs again. `mission.started_at` is the time of the start. `block`, `folder`, and `started_at` each have a value, or each has none, and `session` has a value only with a tab. Each mission from before migration 4 has none. Migration 9 rebuilds the `mission` table for these rules, because SQLite cannot change the `CHECK` of a table.
- `mission.branch` holds the branch `lander/<name>` that a start made for the worktree of the mission. A plan mission and a review mission work in a worktree at a detached HEAD, so they have no branch. Each mission from before migration 10 has none. Telemetry links a PR to a payload with no Issue only when the head branch of the PR is the branch of the mission of the payload. A start for a PR writes that PR as the change PR of its payload, with the payload.
- A mission with a `plan` row is a plan mission. It plans one Issue, or one Project in the Repo of the mission, and it has no `payload` row. Its `folder` is a worktree of the Repo at its HEAD with no branch, one for each Issue and each Project. A plan mission runs until a later mission has a payload of its Issue, or of an Issue of its Project in its Repo. A later mission has a higher ID.
- A `required_check` row names a check that GitHub requires before the merge of the PR. GitHub gives this as `isRequired` on a check run of the head commit. The row stays after a new push, so the new head commit waits for a run of the check.
- A `comment` row holds a text on a PR: the body of the PR, a comment on the PR, or a comment in a review thread. `comment.mission_id` names the mission that posted the text. A text is the text of a mission when the GitHub account of the user posted it on a change PR or a fix PR of a payload of the mission, or on a promotion PR that carries a payload of the mission, after the start of the mission. On a promotion PR, it is a text of the newest such mission. GitHub gives the account as `viewerDidAuthor`, because telemetry and each mission use the sign-in of the gh CLI.
- A `merge_yes` row is the yes of the user to the merge of a PR, for a Repo with the merge gate `ask`.
- A `review_candidate` row is an open PR in a GitHub repository of the config, as telemetry read it. `mine` is 1 for a PR that the signed-in user opened. A PR that closed loses its row. `teams` and `paths` are JSON arrays of names. Migration 11 makes the table again with `mine`, and with `reviewed_at` in place of `reviewed`. The new table has no rows, and the next poll of telemetry writes them.
- A `review_skip` row is a skip of the user, not a fact from GitHub. A `review_mission` row links a mission to the PR that it reviews. A review mission has no `payload` row. No column stores the place of a PR in the review queue: `src/core/review-queue.ts` gives the order from the rows and the rules of the config.
- `review_mission.by_hand` is 1 for a review that the user started by hand with `lander review`. Each review mission from before migration 11 is a review of the queue. A review by hand runs while its PR has a `review_candidate` row, and while neither `reviewed_at` nor the `skipped_at` of its PR is after `mission.started_at`. `s` on its line writes a `review_skip` row.
- A `review_claim` row holds the start of a review mission of one PR while that start runs: from before its tab opens until it writes the `mission` row, or until it fails. So a second start of the PR finds the claim, and starts no second mission. `pid` is the process of the start. The claim of a process that does not run is stale, and the next start replaces it. `github_repo` is in lowercase, because GitHub matches the names of repositories in any case.
- A `promote_yes` row is the yes of the user to the promotion of one commit to one rung, for a Repo with the gate `promote_prod = "ask"` and a `promote` kind with no PR.

## Tables

```mermaid
erDiagram
  repo {
    INTEGER id PK
    TEXT name UK "the name of the folder of the Repo in config.toml"
  }
  rung {
    INTEGER id PK
    INTEGER repo_id FK
    TEXT name "dev, staging, or prod"
  }
  repo ||--o{ rung : "repo_id"
  project {
    INTEGER id PK
    TEXT tracker "github or linear"
    TEXT source_id "the ID in the Tracker, unique with tracker"
    TEXT title
    TEXT url
  }
  issue {
    INTEGER id PK
    INTEGER repo_id FK
    INTEGER project_id FK
    TEXT tracker "github or linear"
    TEXT source_id "the ID in the Tracker, unique with tracker"
    TEXT key "the ID that the Tracker shows, for example DATA-123"
    TEXT title
    TEXT body
    TEXT url
    TEXT state "open or closed, from the Tracker"
    TEXT labels "a JSON array of the label names, from the Tracker"
  }
  repo ||--o{ issue : "repo_id"
  project |o--o{ issue : "project_id"
  blocked_by {
    INTEGER issue_id PK, FK
    INTEGER blocker_id PK, FK "the Issue that blocks issue_id"
  }
  issue ||--o{ blocked_by : "issue_id"
  issue ||--o{ blocked_by : "blocker_id"
  payload {
    INTEGER id PK
    INTEGER mission_id FK
    INTEGER issue_id FK, UK "null for a payload with no Issue"
    TEXT request "the text of a payload with no Issue, else null"
  }
  mission ||--o{ payload : "mission_id"
  issue |o--o| payload : "issue_id"
  pull_request {
    INTEGER id PK
    TEXT github_repo "owner/name, unique with number"
    INTEGER number
    TEXT role "change, fix, or promotion"
    INTEGER payload_id FK "set for a change PR or a fix PR, else null"
    INTEGER rung_id FK "set for a promotion PR, the rung that it promotes to"
    INTEGER opened_at
    TEXT head_sha
    INTEGER head_committed_at "the commit time of head_sha"
    TEXT state "open, closed, or merged, from GitHub"
    TEXT merge_sha "set only when merged"
  }
  payload |o--o{ pull_request : "payload_id"
  rung |o--o{ pull_request : "rung_id"
  promotion_payload {
    INTEGER pull_request_id PK, FK
    INTEGER payload_id PK, FK "a payload that the promotion PR carries"
  }
  pull_request ||--o{ promotion_payload : "pull_request_id"
  payload ||--o{ promotion_payload : "payload_id"
  check_run {
    INTEGER id PK
    INTEGER pull_request_id FK
    TEXT commit_sha "unique with pull_request_id and name"
    TEXT name
    TEXT state "queued, running, passed, or failed"
  }
  pull_request ||--o{ check_run : "pull_request_id"
  review {
    INTEGER id PK
    TEXT source_id UK
    INTEGER pull_request_id FK
    TEXT author
    TEXT author_kind "person or bot, from the GitHub account type"
    TEXT state "approved, changes_requested, commented, or dismissed"
    INTEGER submitted_at
  }
  pull_request ||--o{ review : "pull_request_id"
  thread {
    INTEGER id PK
    TEXT source_id UK
    INTEGER pull_request_id FK
    INTEGER resolved "0 or 1, from GitHub"
  }
  pull_request ||--o{ thread : "pull_request_id"
  comment {
    INTEGER id PK
    TEXT source_id UK
    INTEGER pull_request_id FK "one of pull_request_id, thread_id, and issue_id is set"
    INTEGER thread_id FK
    INTEGER issue_id FK
    INTEGER mission_id FK "the mission that posted the text, else null"
    TEXT author
    TEXT author_kind "person or bot"
    TEXT body
    INTEGER posted_at
  }
  pull_request |o--o{ comment : "pull_request_id"
  thread |o--o{ comment : "thread_id"
  issue |o--o{ comment : "issue_id"
  mission |o--o{ comment : "mission_id"
  deployment {
    INTEGER id PK
    INTEGER rung_id FK
    TEXT commit_sha "each live strategy of the rung holds for this commit"
  }
  rung ||--o{ deployment : "rung_id"
  evidence {
    INTEGER id PK
    INTEGER qa_run_id FK
    TEXT command "one command that the QA ran"
    TEXT output
  }
  qa_run ||--o{ evidence : "qa_run_id"
  signal {
    INTEGER id PK
    TEXT source_id UK "the ID of the change, so a second write changes nothing"
    INTEGER observed_at
    INTEGER pull_request_id FK
    INTEGER issue_id FK
    TEXT fact "the sentence that the mission gets"
    TEXT url
    INTEGER wait_rung_id FK "the rung that the merge commit waits for, for a fact of the wait, or null for a change"
  }
  pull_request |o--o{ signal : "pull_request_id"
  issue |o--o{ signal : "issue_id"
  rung |o--o{ signal : "wait_rung_id"
  delivery {
    INTEGER signal_id PK, FK
    INTEGER mission_id PK, FK "the mission that gets the signal"
    INTEGER finished "0 while the send runs, 1 when the harness has the fact"
  }
  signal ||--o{ delivery : "signal_id"
  mission ||--o{ delivery : "mission_id"
  workflow_run {
    INTEGER id PK
    TEXT source_id UK "the ID of the run in GitHub"
    TEXT github_repo "owner/name"
    TEXT workflow "the path of the workflow file, for example .github/workflows/deploy.yml"
    TEXT branch
    TEXT commit_sha "the head commit of the run"
    TEXT state "queued, running, passed, or failed, from the newest attempt"
  }
  github_deployment {
    INTEGER id PK
    TEXT source_id UK "the ID of the deployment in GitHub"
    TEXT github_repo "owner/name"
    TEXT environment
    TEXT commit_sha
    TEXT state "the state of the newest status of the deployment, from GitHub"
  }
  plan {
    INTEGER mission_id FK, UK "the plan mission"
    INTEGER issue_id FK "the Issue that the mission plans, else null"
    INTEGER project_id FK "the Project that the mission plans in the Repo of the mission, else null"
  }
  mission ||--o| plan : "mission_id"
  issue |o--o{ plan : "issue_id"
  project |o--o{ plan : "project_id"
  required_check {
    INTEGER pull_request_id PK, FK
    TEXT name PK "the name of a check that GitHub requires before the merge of the PR"
  }
  pull_request ||--o{ required_check : "pull_request_id"
  merge_yes {
    INTEGER pull_request_id PK, FK "the PR whose merge the user said yes to"
    INTEGER said_at "the time of the yes"
  }
  pull_request |o--o{ merge_yes : "pull_request_id"
  review_skip {
    TEXT github_repo PK
    INTEGER number PK
    INTEGER skipped_at "the time of the last skip"
  }
  review_mission {
    INTEGER mission_id FK, UK "the review mission"
    TEXT github_repo "owner/name of the PR that the mission reviews"
    INTEGER number
    INTEGER by_hand "1 for a review that the user started with lander review, 0 for a review of the queue"
  }
  mission ||--o| review_mission : "mission_id"
  promote_yes {
    INTEGER rung_id PK, FK "the rung that the user said yes to"
    TEXT commit_sha PK "the commit that can go to the rung"
    INTEGER said_at "the time of the yes"
  }
  rung ||--o{ promote_yes : "rung_id"
  mission {
    INTEGER id PK
    INTEGER repo_id FK
    TEXT harness "the name of the adapter that runs the mission"
    TEXT start "manual or auto: how the mission started"
    TEXT session "the ID of the session of the harness, null until the harness gives it"
    TEXT block "the ID of the Rex block of the tab of the mission"
    TEXT folder "the worktree of the mission"
    INTEGER started_at "the time of the start"
    TEXT branch "the branch that Lander made for the worktree of the mission, else null"
  }
  repo ||--o{ mission : "repo_id"
  review_candidate {
    INTEGER id PK
    TEXT github_repo "owner/name, unique with number"
    INTEGER number
    TEXT title
    TEXT author "the GitHub login of the author"
    TEXT url
    INTEGER opened_at
    INTEGER mine "1 when the signed-in user opened the PR"
    INTEGER requested "1 when GitHub asks the signed-in user for a review"
    INTEGER reviewed_at "the time of the latest review of the signed-in user, when it is submitted and not dismissed, else null"
    TEXT teams "the GitHub teams that the PR asks for a review, as org/team"
    TEXT paths "the paths that the PR changes"
  }
  review_claim {
    TEXT github_repo PK "owner/name in lowercase"
    INTEGER number PK
    INTEGER pid "the process whose start of a review mission of the PR runs"
  }
  qa_run {
    INTEGER id PK
    INTEGER payload_id FK
    INTEGER rung_id FK
    TEXT commit_sha "the commit that is live on the rung, unique with payload_id and rung_id"
    TEXT result "pass or fail"
    INTEGER reported_at "the time of the QA report"
  }
  payload ||--o{ qa_run : "payload_id"
  rung ||--o{ qa_run : "rung_id"
```

## Stages

`stage` in `src/core/stage.ts` is a pure function. It gives the stage of a payload, with its reason, from the rows that `readPayloadRows` reads. The stages `merged` and `qa-passed` also give the merge commit, its PR, and the rung that the commit climbs to next. The stage `qa` gives the merge commit, its PR, and the rung where the commit waits for its QA report. An Issue that no mission has has no payload. For such an Issue, `readIssueRows` reads only its blockers, and `stage` gives `planned`.

The newest change PR or fix PR of the payload decides the stage. "Newest" sorts by `opened_at`, then by `id`. The merge commit of that PR climbs the rungs. A new fix PR is the newest PR, so the payload goes back before the first rung. After the fix merges, its merge commit starts the climb again at the first rung.

CI passed when each check that counts passed on the head commit. The `required_check` rows of the PR count. A PR with no `required_check` row counts each `check_run` and each `workflow_run` of its head commit, because `gh pr merge --auto` merges such a PR at once.

A review thread has an answer when it is resolved, or when the mission answered the last comment of another author: `head_committed_at` is after that comment, or a comment of the mission is after it, or both. Only the `pull_request.state` that GitHub gives moves a payload to merged. A `merge_yes` row and a `promote_yes` row change no stage.

| Stage | `kind` | Example reason | Rows that cause it |
|---|---|---|---|
| planned | `planned` | blocked by #12 | The Issue has no payload, or its payload has no `pull_request`. A `blocked_by` row names a blocker Issue that is open and has no merged `pull_request`. |
| planned | `planned` | no mission yet | The Issue has no payload, and no blocker holds it. |
| working | `working` | no PR yet | The payload has no `pull_request`, and no blocker holds it. Or its newest `pull_request` is closed with no merge. |
| CI | `ci` | waiting for CI: check `test` is running | The newest `pull_request` is open. A check that counts is queued, running, or failed, or a `required_check` has no `check_run` of the head commit. |
| in review | `in-review` | waiting for an answer to greptile-apps[bot] | The newest `pull_request` is open, and CI passed. An open `thread` waits for an answer. The author of its last comment from another author gives the reason. |
| mergeable | `mergeable` | approved by alice | The newest `pull_request` is open, CI passed, and each `thread` has an answer. The last `review` of each author gives the reason, because GitHub can wait for an approval. |
| merged | `merged` | waiting for dev | The newest `pull_request` is merged. The first rung has no `deployment` of its merge commit. |
| QA on a rung | `qa` | live on dev, waiting for the QA report | A `deployment` puts the merge commit on the rung, and no `qa_run` of the payload has that rung and commit. QA passed on each rung before it. |
| QA failed | `qa-failed` | QA failed on dev, waiting for a fix PR | A `deployment` puts the merge commit on the rung, and its `qa_run` failed. QA passed on each rung before it. |
| QA passed on a rung | `qa-passed` | QA passed on dev, waiting for prod | A `qa_run` of the merge commit passed on the rung. The next rung has no `deployment` of the merge commit. |
| landed | `landed` | QA passed on prod | Each rung has a `deployment` and a passed `qa_run` of the merge commit, the last rung included. |
| no QA rungs | `no-qa-rungs` | merged, and the Repo has no QA rungs | The newest `pull_request` is merged, and the Repo has no `rung` rows. |
