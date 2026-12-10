# Data model

SQLite is the one source of state of Lander. `src/core/schema.sql` creates the tables. `openDatabase` in `src/core/database.ts` runs this migration when `PRAGMA user_version` is 0.

- Each table is `STRICT`. Each column that holds the ID of another row is a foreign key.
- No column stores a stage. Each `state` and `result` column holds a fact from GitHub, Linear, or a QA report, and no other row gives it.
- Times are milliseconds since the Unix epoch, in UTC.
- The rungs of a Repo climb in the order dev, staging, prod. A Repo with no `rung` rows has no QA rungs.
- A `signal` row has a unique `source_id`, so a second write of the same signal changes nothing.

## Tables

```mermaid
erDiagram
  repo {
    INTEGER id PK
    TEXT name UK "the key of the Repo in config.toml"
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
  }
  repo ||--o{ issue : "repo_id"
  project |o--o{ issue : "project_id"
  blocked_by {
    INTEGER issue_id PK, FK
    INTEGER blocker_id PK, FK "the Issue that blocks issue_id"
  }
  issue ||--o{ blocked_by : "issue_id"
  issue ||--o{ blocked_by : "blocker_id"
  mission {
    INTEGER id PK
    INTEGER repo_id FK
    TEXT harness "the name of the adapter that runs the mission"
  }
  repo ||--o{ mission : "repo_id"
  payload {
    INTEGER id PK
    INTEGER mission_id FK
    INTEGER issue_id FK, UK "null for a task with no Issue"
    TEXT task "the text of a task with no Issue, else null"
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
  qa_run {
    INTEGER id PK
    INTEGER payload_id FK
    INTEGER rung_id FK
    TEXT commit_sha "the commit that is live on the rung, unique with payload_id and rung_id"
    TEXT result "pass or fail"
  }
  payload ||--o{ qa_run : "payload_id"
  rung ||--o{ qa_run : "rung_id"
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
  }
  pull_request |o--o{ signal : "pull_request_id"
  issue |o--o{ signal : "issue_id"
  delivery {
    INTEGER signal_id PK, FK
    INTEGER mission_id PK, FK "the mission that got the signal"
  }
  signal ||--o{ delivery : "signal_id"
  mission ||--o{ delivery : "mission_id"
```
