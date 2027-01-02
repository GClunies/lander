# Data model

SQLite is the one source of state of Lander. `src/core/schema.sql` creates the tables. The file is a list of migrations. Each migration ends with the line that raises `PRAGMA user_version` to its number. `openDatabase` in `src/core/database.ts` runs each migration that the database does not have yet. A migration runs with the foreign keys off, so it can rebuild a table that other tables reference. It commits only when `PRAGMA foreign_key_check` finds no row that names a row that does not exist. Migration 14 gives the tables `agent`, `work`, `promotion_work`, and `review_agent` and the columns `agent_id` and `work_id` their names. It runs with `PRAGMA legacy_alter_table = OFF`, because the SQLite of Bun runs with it on, and with it on a rename of a table does not change the foreign keys of the tables that reference it.

The database of the user is `~/.local/share/lander/lander.db`. The board and telemetry use the file at the same time, so a connection waits up to 5 seconds for a write of another connection to end.

- A `work` row ties one Issue or one request to its agent, so each Issue or request of an agent has its own PR and its own climb.
- `work.start_status` is the JSON of `issue.status` at the time that the start wrote the row. It is the JSON `null` for an Issue with no status. It has no value for a request and for each row from before migration 36. Telemetry sets the started status only while this value is equal to `issue.status`, so a status that a person sets after the start stays.
- Each table is `STRICT`. Each column that holds the ID of another row is a foreign key.
- No column stores a stage. Each `state`, `result`, and `outcome` column holds a fact from GitHub, Linear, or a QA report, and no other row gives it. `agent_state.stage` is history: it holds the name of a stage that was, and no code reads it to decide a stage or a state.
- Times are milliseconds since the Unix epoch, in UTC.
- The rungs of a Repo climb in the order dev, staging, prod. A Repo with no `rung` rows has no QA rungs.
- A `signal` row has a unique `source_id`, so a second write of the same signal changes nothing.
- `signal.origin` names the source of the fact: `GitHub`, `Linear`, or `Lander`. The producer writes the fact in `signal.fact` and the next step in `signal.action`. A null action keeps the signal on the board but out of delivery. A nonempty action gives the text of the `Do:` line.
- `signal.head_sha` names the head commit that the signal needs for delivery. Telemetry skips a signal when that commit differs from `pull_request.head_sha`. A signal that does not depend on the head commit has null here, so a failure on the merge commit still reaches the agent.
- Migration 41 rebuilds `signal` once to add `origin`, `action`, and `head_sha`. It keeps the signal IDs, links to rungs, and delivery records, so an earlier signal that still needs action and has no finished delivery can reach its agent after the upgrade. Only this backfill reads the v40 fact formats to recover instructions, Issue changes, and failure details that the old rows did not store separately. It uses source IDs and related rows to identify commits and leaves the head null when it cannot identify one.
- A workflow run or deployment can concern more than one PR. The signal source IDs are `workflow_run:<run ID>:<attempt>:<state>:<PR ID>` and `deployment_status:<status node ID>:<PR ID>`, where the PR ID is `pull_request.id`. Migration 41 appends that ID to old source IDs with a PR.
- A v40 GitHub Issue signal that says only that the Issue changed cannot distinguish a text edit from a Project change. Migration 41 prefixes its source ID with `v40:` only if the signal is pending for a running agent and no other signal for that Issue shares the revision, even one already delivered. For a source that Lander follows, `restoreEdits` checks the revision against GitHub history. A failed read leaves the prefix for the next poll. A successful read removes it and gives the signal a new fact and an action only if the title, body, or both changed.
- Before delivery, `undeliveredSignals` checks the current base verdict for `base:` and calls `currentMergeStage` for held `mergeable:` and `unanswered:` signals. The stage must still be `mergeable` or `in-review`, respectively, for an open promotion PR or for the newest PR of the work if it is open. A close, move, or deletion of an Issue needs no action if telemetry has since read a merged PR for its work.
- `currentBlockerAction` allows only the latest `ready:` signal for an open Issue with no PR and no active blocker, and only the latest `blocked_by:` signal for each pair still linked by an active blocker. A blocker is active while it is open and has no merged PR. These delivery checks leave the signals on the board.
- A done signal has source ID `done:<work ID>:<merge commit>` and links to the merged PR. Its action gives the exact `lander end` command with the first Issue URL in work ID order or the merged PR URL for a request. An agent with several Issues waits until all are done before it runs the after-merge steps, writes its closing report, and ends.
- The `delivery` row of a signal and an agent gives the state of that delivery. With no row, telemetry did not send the fact. With `finished = 0`, the send started and did not finish. With `finished = 1`, the harness has the fact. Telemetry writes the row with `finished = 0` before `deliver`, and sets `finished = 1` after `deliver` returns. A `deliver` that fails removes the rows that its send wrote, because the harness does not have the fact. When telemetry stops during the send, the row keeps `finished = 0`. Telemetry cannot know if the harness got the fact, so if the signal still needs delivery, telemetry sends it again with the mark of a repeat at the end of the `Signal` line. A clean stop waits for each delivery that runs, so it leaves no row with `finished = 0`. Each delivery from before migration 12 has `finished = 1`, because telemetry wrote those rows after the harness had the fact.
- A `workflow_run` row and a `github_deployment` row are facts of a commit, not of a PR, because one commit can be in two PRs. Telemetry writes them for the head commit and the merge commit of each PR. Telemetry also writes a `check_run` row for each check of the head commit and of the merge commit of each PR, with the commit that the check ran on. Only the rows of the head commit decide CI before the merge. After the merge, only the `workflow_run` rows of the merge commit with the event `push` change a stage, and no `check_run` row of the merge commit does. The `state` of a skipped run is `passed`, and its signal says that it was skipped. A `deployment` row is different: it is the proof that a commit is live on a rung. Telemetry writes it only when each `live` strategy of the rung holds for the commit.
- `workflow_run.event` is the event that started the run, for example `push`. Telemetry writes it with the row and never changes it, so a row from before migration 35 has none, also after a new attempt of its run. A new attempt keeps the row of its run and changes its `state`, and each state of each attempt that telemetry reads gives one signal per PR.
- `workflow_run.attempt` and `workflow_run.url` hold the latest attempt number and the link to the run. A `workflow_rerun` row names the failed attempt that the user confirmed. Each run has at most one pending re-run. Telemetry records the send before it calls GitHub and the acceptance when GitHub accepts the request. After a restart it checks the run rather than sending the same request again.
- `pull_request.push_runs_read` is 1 when a read of the push runs of the merge commit that started 60 seconds or more after `merged_at` succeeded, and 0 before that. GitHub starts the runs of a merge some seconds after it, so before such a read, no run can mean that no run has started yet. `stage` has no clock, so the row holds this fact. Migration 35 sets it to null for each PR that merged before it, and the runs of such a PR decide no stage, so no Issue that was done opens again.
- Telemetry writes one `rung` row for each rung of the `.lander.toml` of each Repo of the config.
- A promotion PR has the role `promotion` and the rung that it promotes to. A `promotion_work` row links it to each Issue or request whose merge commit is in the commits of the PR.
- A change PR and a fix PR belong to an Issue or request. Telemetry writes a PR as a fix PR when its Issue or request has a merged PR already, for example after a QA failure.
- A `qa_run` row is the QA report of an agent for the merge commit that is live on a rung. `lander qa report` writes it only while the stage of the Issue or request is QA on that rung, with one `evidence` row for each command that the QA ran. `qa_run.reported_at` is the time of the report. Migration 13 rebuilds the `qa_run` table for this column, because SQLite cannot add a column with no default and no null. Each report from before migration 13 has the time of the migration.
- `qa_run.qa_check` is the `qa_check` that the rung had in the `.lander.toml` when the report came, or null. A `qa_check_run` row is the one run of that command for the report: its exit code, or the failure `timeout` or `launch` when it did not end. Only telemetry writes it, after a passing report, so a run for one commit or rung never passes another. Each report from before migration 28 has no QA check.
- While a merge commit waits for a rung, telemetry writes a signal with the source ID `wait:<rung ID>:<commit>:<n>` after each 30 minutes of the wait, where `n` counts the intervals. The wait for the first rung starts at the `observed_at` of the signal of the merge. The wait for each other rung starts at the pass on the rung before it: the `ran_at` of the `qa_check_run` row of the QA pass, or its `reported_at` when it has no QA check. A promotion that waits for the yes of the user waits from the later of that time and the yes: the `said_at` of its `promote_yes` row, or the `submitted_at` of the first approval of a promotion PR to the rung that carries the Issue or request. No column stores the wait: the rows give it.
- `signal.wait_rung_id` is the rung of the wait for a signal of a wait, and null for a signal of a change. The age on the board counts only the signals of a change. Each signal from before migration 13 is a change.
- `signal.step` is the step of the Lifecycle in the detail pane that the signal stands under: `opened`, `ready`, `pr`, `ci`, `review`, `merged`, `qa`, or `done`. The producer of the signal gives it, and each signal of a promotion PR gets `qa`, because a promotion is work after the merge. It changes no stage and no delivery. Migration 38 rebuilds `signal` with it, and each row keeps its ID. It fills each older row from the start of its `source_id`. For a check and a workflow run, the commit of the stored `workflow_run` row tells the merge commit from the head commit. A check whose URL names no stored run gets `ci`, because no row tells its commit. A run on a merge commit that is also the head commit gets `ci`. Each signal of a deployment gets `qa`.
- A `write` row is one write of Lander to an Issue or a Project in a Tracker. Its `source_id` is unique. A write of the user from the board or the CLI has `edit:<UUID>`, `create:<UUID>`, or `delete:<UUID>`. A write that telemetry derives has the ID that names it, so each poll derives it one time: `start_status:<tracker>:<ID of the Issue>:<ID of the agent>` for the started status of an Issue whose agent started, `status:<tracker>:<ID of the Issue>:<ID of the rung>:<merge commit>` for the `status` of a rung, `closed:<tracker>:<ID of the Issue>` for the close of a landed Issue, which is a write of the `state` of a GitHub Issue and of the `status` of a Linear Issue, the first done state of its team, and `landed_status:<tracker>:<ID of the Issue>` for the status "Done" of a landed GitHub Issue.
- `write.base` is the value of the field that the user saw when the board or the CLI read the Issue for the write, or that Lander had stored when telemetry derived it, and `write.value` is the new value, each as JSON. A create has no base, and its value holds the fields of the new Issue. Before the send, telemetry reads the Issue from the Tracker: a current value that is not the base makes the write skipped, because a person changed the value after Lander read it. A write that adds or removes one element of a list compares only that element. The value of a write of the field `status` holds the `name` of the status, and its `project` names where the write goes: null for the status of the Issue itself, which the started status sets on both Trackers, a GitHub Project with its ID and name for the item in that Project, or `each` for each item in an open GitHub Project whose Status field has the option. Only telemetry writes `each`, for the `status` of a rung and for the status "Done" of a landed GitHub Issue.
- `write.outcome` is null while the write is pending, and then done, skipped, or failed. A skipped or failed write has a `reason`. The outcome is a fact of the answer of the Tracker, and no other row gives it.
- A create has no `issue_id` until a read of the Tracker shows the new Issue. Its `repo_id`, `tracker`, and `source` name where it goes. The delete of a Project has its `project_id`, and no Issue, Repo, source, or `tracker`: it takes its Tracker from its Project. Each other write takes them from its Issue. The value of a Linear create holds the UUID that the new Issue gets, from the time that the write is made, so a create that goes out again finds the Issue. A GitHub create takes no such ID, so telemetry records the ID that GitHub gives in the value as soon as the create returns.
- `sent_at` holds the time that telemetry first sent the mutation or the create of a write, in a transaction of its own before the call. A later write of the same field takes the value of a done write as a base only when that write has `sent_at`, and a GitHub create with `sent_at` and no ID looks for its Issue before it goes out again.
- A delete is a write of the kind `delete`, of the field `issue` for an Issue and `project` for a Project. Its base is each link that the user agreed to drop, as JSON: `blockers`, `blocking`, `parent`, and `children` of an Issue, and `members` of a Project, each Issue with its ID in the Tracker and its key. A link joins the target to an Issue in a source of the config: an open blocker, an open Issue that the target blocks, the parent and each sub-issue in any state, and each member that the board shows, which is open or has a `work` row. These are the links that the user saw, less each link that a re-wire write takes away. Its value holds `rewire`, the IDs of its re-wire writes. The board or the CLI adds the re-wire writes and the delete in one transaction, the delete last. The delete is done when the Tracker no longer gives the target, and the next poll closes the row of a deleted Issue. No row is removed.
- A write of the field `parent` sets the parent of a sub-issue. Only the re-wire of a delete makes one. Its base and its value are an Issue with its ID in the Tracker and its key, or null.
- Migration 15 turns each signal with a source ID that starts with `status:`, `closed:`, or `landed_status:` into a done write with the same source ID, the field `state` for a close and `status` for the others, with no base and no value. The signals stay. The board and the CLI do not list these writes.
- An `issue_project` row links an Issue to one of its Projects, with `position`, the place of the Project in the order of the Tracker, and the Status option of the item of a GitHub Issue in that Project. A Linear Issue has one Project at most and no Status there, because its workflow state is in `issue.status`. The board shows an Issue under the Project with `position` 0. Migration 15 makes the table from `issue.project_id`, and the next poll reads the other Projects.
- `issue.parent_id` is the parent of the Issue, when the parent has a row in a Repo of the config, and else null. Telemetry writes it after the rows of each poll, as it writes `blocked_by`. Migration 18 adds the column, and rebuilds the `write` table for the delete, the parent write, and `write.project_id`, because SQLite cannot change the `CHECK` of a table. Each `write` row keeps its ID. The new `CHECK` holds the JSON of a delete, a `rewire` array in its value and an object as its base, and of a parent write, an Issue with its `id` and `key` or null as its base and its value.
- `issue.source` is the GitHub repository or the Linear team of the Issue. Migration 15 takes it from the URL of a GitHub Issue and from the key of a Linear Issue. `issue.assignees`, `issue.milestone`, and `issue.status` hold each value with its ID in the Tracker, as JSON. `issue.priority`, `issue.due_date`, and `issue.estimate` are null for a GitHub Issue. `issue.estimate` is the number that Linear stores for the estimate of a Linear Issue, or null when it has none, and migration 32 adds the column, with no estimate for each Issue until the next poll reads it. A write of the field `estimate` has the estimate as its base and its value, each a JSON object with the number as `id` and its label as `name`, or null for no estimate. A write of the field `team` moves a Linear Issue, with the key of its team as its base and the key of the new team as its value, and the next poll gives the row the source, the key, and the Repo of the new team when a Repo names it, and else closes the row.
- An `option` row is one value that a user can pick for an Issue of a source: a label, a person, a milestone, a Project, or a status. `parent` is the ID in the Tracker of the GitHub Project of a Status option, or of the Linear Project of a project milestone. A status with no `parent` is a status of an Issue itself: an issue status of a GitHub repository or a workflow state of a Linear team. The GitHub issue status of the category `duplicate` has no row, because GitHub needs the other Issue to set it. `start` is 1 on the started status of the source: the first GitHub issue status of the category `started`, or the workflow state of the rule of the Linear team for the event `start` with no target branch. It is 0 on each other row, so a team with no such rule has no row with 1, and its Issues get no started status. Telemetry replaces the options of a source in one transaction, in the order of the Tracker, after a read that succeeded and only when they changed, so the order of `option.id` is the order of the Tracker. An `option` row of the kind `team` is a Linear team of the workspace, with its key as `source`, its ID, and its name, which a Linear Issue can move to. Telemetry replaces the teams in their own transaction, so a read of the options of a source keeps them. The `option` rows of the kind `estimate` of a Linear team are the values of its estimate scale in order, each with the number that Linear stores as `source_id` and its label as `name`, for example `3` and `M` on a T-shirt scale, and a team with estimates off has none. Migration 32 rebuilds the `write` table and the `option` table for the estimate, because SQLite cannot change the `CHECK` of a table, and each row keeps its ID. It drops each Linear option that is not a team, so a team has no options until telemetry reads its estimate scale with them, and a team with options and no estimate rows has estimates off.
- `issue.status` is the status of the Issue itself: the built-in issue status of a GitHub Issue, or the workflow state of a Linear Issue. It is null for a GitHub Issue with no status. `issue.status_position` is the place of that status in the order of its Tracker: the `position` of a Linear workflow state, or the index of a GitHub issue status in `planningStatuses` of its repository. The `option` rows cannot give this place, because Duplicate has no row, and a new status has no row until telemetry reads the options again. The Status of a GitHub Project item is in `issue_project.status_option`.
- `issue.phase` is the type that the Tracker stores with the status: `triage`, `backlog`, `planned`, `started`, `completed`, `cancelled`, or `duplicate`. An open GitHub Issue with no status is in `backlog`, and a closed one is in `completed`. The phase is null until the first read of the Issue after migration 34. It is a fact of the Tracker and not the stage, and `stage` does not read it.
- Migration 34 rebuilds the `issue` table and the `option` table, because SQLite cannot change the `CHECK` of a table. Each row keeps its ID. `issue.workflow_state` becomes `issue.status`, and `issue.status_position` and `issue.phase` are new, with null in each row. The new `CHECK` of `option` takes a GitHub status with no `parent`. Each older status write of a GitHub Issue with no Project gets `each` as its `project`. The next poll fills the open rows by its normal read, and it reads each closed row by ID. This gives no signal. Until then, a GitHub Issue takes no status write, because the write would have no status as its base.
- `issue.labels` holds the labels of the Issue in its Tracker, as a JSON array of names. An edit of the labels of an Issue checks them: it adds only a label that the Issue does not have, and it removes only a label that the Issue has.
- `agent.block` and `agent.folder` hold the `Tab` of the harness contract: the Rex tab and the worktree. `agent.session` holds the session of the harness. A start writes the tab when the tab opens, and it writes the session when the harness gives it, so `session` can have no value for a time. A start whose harness gives no session removes its rows, with each row that names them through a foreign key, for example a PR that telemetry linked to its Issue or request and the facts of that PR. A resume puts the new tab in `block`. `agent.started_at` is the time of the start. `block` and `folder` each have a value, or each has none, an agent with a tab has a start time, and `session` has a value only with a tab. Each agent from before migration 4 has none of them. An agent that migration 30 makes from an end record of an agent that an end removed has no tab and the start time of that record. Migration 9 rebuilds the `agent` table for these rules, and migration 30 rebuilds it for the agent with a start time and no tab, because SQLite cannot change the `CHECK` of a table.
- `agent.branch` holds the branch that a start made for the worktree of the agent: the branch prefix of the Repo at that start and then the name, for example `lander/<name>`. A review agent works in a worktree at a detached HEAD, so it has no branch. Each agent from before migration 10 has none. Telemetry links a PR to a request only when the head branch of the PR is the branch of the agent of the request. A start for a PR writes that PR as the change PR of its request, with the `work` row of the request.
- `agent.tab_name` holds the name of the Rex tab that Lander chose at the start of an agent for an Issue or a Project. A resume gives the new tab this name, because a lost tab can be gone from Rex, and the title of the Issue or the Project can change after the start. A request, a PR, and a review have none, and so does each agent from before migration 16.
- `agent.project_id` is the Project of an agent that a Project start made, also when the start had one Issue. It is null for each other agent and for each agent from before migration 36. A blocked Issue of an agent with a Project gets no started status until nothing blocks it. A blocked Issue of an agent with no Project gets it, because the user said yes to that start.
- Migration 19 removes the `plan` table, and the `agent` row of each of its rows with each row that names that agent.
- Migration 33 removes the three tables that migration 20 added for a review of the merged changes of a Project, and first the `agent` row of each such review with each row that names that agent.
- `project.summary` and `project.body` hold the text of a Project as the last poll read it: the `shortDescription` and the `readme` of a GitHub Project, and the `description` and the `content` of a Linear Project. A text that the Tracker gives as null is an empty string. An edit of either is a write of the kind `set` and the field `summary` or `body`, with the `project_id` of its Project and no Issue. Each mutation of a title, a body, or a summary asks for the text that the Tracker stored, and telemetry commits that text as the `value` of the write as soon as the call returns, because Linear rewrites Markdown.
- A `draft` row holds the text of the user for one title or body of an Issue, or one summary or body of a Project, with `base`, the text in the Tracker that the edit started from. The board writes it at each change of the title field and of the editor. A save adds the write and sets `write_id` in one transaction, and a further change sets `write_id` to null. Telemetry deletes the draft in the transaction that settles its write done. A skipped or failed write keeps its draft.
- Migration 20 adds `project.summary`, `project.body`, and the `draft` table, and rebuilds the `write` table for the set of the summary and the body of a Project. Each `write` row keeps its ID.
- A `required_check` row names a check that the rules of the base branch of the PR require before its merge: a check of an active rule of the type `required_status_checks` of a ruleset, or a check of the classic branch protection. A poll reads the rules of each base branch one time, and makes the rows of each open PR on that branch the checks that the rules require now. So a check is required before any run of it starts, and a new head commit waits for a run of the check. A failed read changes no row, and a closed or merged PR keeps its rows.
- A `comment` row holds a text on a PR or an Issue: the body of the PR, a comment on the PR, a comment in a review thread, or a comment on an Issue, with `comment.issue_id`. `comment.agent_id` names the agent that posted the text. A text is the text of an agent when the GitHub account of the user posted it on a change PR or a fix PR of an Issue or request of the agent, or on a promotion PR that carries an Issue or request of the agent, after the start of the agent. On a promotion PR, it is a text of the newest such agent. GitHub gives the account as `viewerDidAuthor`, because telemetry and each agent use the sign-in of the gh CLI. A comment on an Issue is a text of the newest agent with a `work` row of the Issue that started at or before it, when the signed-in user wrote it, `viewerDidAuthor` on GitHub or `user.isMe` on Linear.
- A `merge_answer` row is the answer of the user to the merge question of one change PR or fix PR, which its agent records with `lander merge answer`: `yes` for this PR only or for every PR of its Repo, or `no`. A later answer for the same PR replaces it. A `merge_repo_yes` row is the yes of the user for every PR of one Repo. The mergeable fact of a PR names what its agent does, from these rows and the merge gate at the time that telemetry writes the fact, with `mergeActionOf` in `src/core/merge.ts`. A merge gate that `config.toml` or `.lander.toml` sets wins over a `merge_repo_yes` row. Migration 22 drops the table of the answers of the user on the board, with its rows. Migration 27 adds the tables of the answers in the tab of the agent, with no rows.
- A `review_candidate` row is an open PR in a GitHub repository of the config, as telemetry read it. `mine` is 1 for a PR that the signed-in user opened. A PR that closed loses its row. `teams` and `paths` are JSON arrays of names. Migration 11 makes the table again with `mine`, and with `reviewed_at` in place of `reviewed`. The new table has no rows, and the next poll of telemetry writes them.
- A `review_skip` row is a skip of the user, not a fact from GitHub. A `review_agent` row links an agent to the PR that it reviews. A review agent has no `work` row. No column stores the place of a PR in the review queue: `src/core/review-queue.ts` gives the order from the rows and the rules of the config.
- `review_agent.by_hand` is 1 for a review that the user started by hand with `lander review`. Each review agent from before migration 11 is a review of the queue. A review by hand runs while its PR has a `review_candidate` row, and while neither `reviewed_at` nor the `skipped_at` of its PR is after `agent.started_at`. `s` on its line writes a `review_skip` row.
- A `review_claim` row holds the start of a review agent of one PR while that start runs: from before its tab opens until it writes the `agent` row, or until it fails. So a second start of the PR finds the claim, and starts no second agent. `pid` is the process of the start. The claim of a process that does not run is stale, and the next start replaces it. `github_repo` is in lowercase, because GitHub matches the names of repositories in any case.
- A `promote_yes` row is the yes of the user to the promotion of one commit to one rung, for a Repo with the gate `promote_prod = "ask"` and a `promote` kind with no PR.
- An `issue_claim` row holds one Issue for the start of an agent of that Issue, or of a Project that has it, while that start runs, as a `review_claim` row holds a PR. A Project start writes one row for each Issue that it prepared, or none. When the start writes the `agent` row, the `work` row of the Issue holds it.
- A `takeover_claim` row holds one PR for the start of an agent that takes over that PR, while that start runs, as a `review_claim` row holds a PR. When the start writes the `agent` row, the `pull_request` row of the PR holds it.
- An `agent_end` row is the end of an agent, and each row names its agent. The `agent` row stays after each end, so its Repo, its harness, and its start come from that row. An end that is not at done writes one row for each Issue of the agent, so an agent of a Project writes one row for each Issue, and it removes each row that names the agent, apart from its `agent_end`, `agent_state`, `agent_resume`, and `follow_up` rows, so an open Issue is ready or blocked again and its PRs and QA runs go. Its reason is `deleted` when the Issue has the signal `issue:<tracker>:<source_id>:deleted` of telemetry, `closed` for each other closed Issue, and `by_hand` for each end of the user. Its `done_at` is the time when the Issue was done, from `doneAt` of `src/core/done.ts`, for an Issue in a final stage at an end by hand, and null for each other row, so `lander metrics` counts that Issue done and not given up after its rows go. An end at done writes one row with no Issue: `done` with the closing report, from `lander end` at done, or `upgrade`, from migration 26, and it keeps each row of the agent. An agent has one row with no Issue at most, and one row for each Issue at most. Its `cleaned_at` is null until telemetry closed the tab, removed the worktree, and deleted the branch of an agent that ended at done or at the upgrade. An end that is not at done keeps the worktree and the branch, so its rows have no `cleaned_at`. An agent with an `agent_end` row has ended: telemetry delivers no signal to it, and resumes it never.
- An `agent_state` row is one state of an agent as telemetry saw it: `turn` while a harness turn runs, `waiting` while the agent waits for a fact that it expects, `needs_you` with the reason of its state, and `unobserved` from a clean stop of telemetry until telemetry sees the agent again. `stage` is the name of the stage of the line that decided the state, and null when no line has a stage, for example for a review agent, and for `unobserved`. Only telemetry writes the rows, and only when the state differs from the newest row of the agent, so a repeat of the same state writes nothing. No code reads them to decide a stage or a state. An agent from before migration 30 has none.
- An `agent_resume` row is one resume of an agent in a new tab, in the transaction that moves the agent to that tab, with `started_by`: `user` for `t` on the board and for `lander review`, and `telemetry` for its auto resume. A resume that finds the agent in another tab writes no row.
- A `follow_up` row is one piece of work that an agent left open on its Issue, from `lander follow-up`, which writes it only while the agent runs. `body` says what is open, and `title` is the title of the Issue that it proposes. `action` records the proposal: `create` for the Issue alone or `start` for the Issue and an agent. The rows of an agent show only after its end, because an agent that runs can still add one. `write_id` is the last create of the follow-up, and that `write` row holds the title that the user gave. `start_agent` is 1 if the user chose to start an agent on that create, or 0 otherwise. A `work` row or an `agent_end` row for `write.issue_id` tells whether an agent started on the new Issue. `dismissed_at` is the time when the user dismissed it. No column holds the result of a follow-up: it is open with no create or after a failed create, pending while the create has no outcome, created when the create is done, with the Issue of `write.issue_id`, and dismissed when `dismissed_at` has a value.
- `pull_request.merged_at` is the time of the merge that GitHub gives as `merged_at`, set only for a merged PR, and null until telemetry reads it. Telemetry writes it from the read of the PR in each poll, with no signal, so a merged PR from before migration 30 gets it at the first poll whose read of the PR succeeds.
- Migration 26 rebuilds `agent_end` with its rows, and writes one `upgrade` row for each agent of Issues or requests whose newest change PR or fix PR of each of its rows of `work` merged and passed QA on each rung of its Repo, as `stage` reads the same rows, so an agent whose work was done before the upgrade gets no done fact and ends with the cleanup of a done end.
- Migration 23 drops `agent.start`. Each agent and each row that names it stays. An agent with a tab and no session is then the same as an agent whose start process stopped before its harness gave the session: telemetry delivers no signal to it and does not resume it.
- Migration 25 adds the `issue_claim` and `takeover_claim` tables with no rows.
- `pull_request.base_branch` is the base branch of the PR, and `pull_request.merge_verdict` is the last verdict of GitHub on the merge of the PR with it: `conflict` for the `mergeable_state` `dirty`, `behind` for `behind`, which GitHub gives when the base branch requires an up-to-date branch, and `clear` for each other state. `merge_verdict_sha` is the head commit that the verdict is for. Each read of the PR writes them, and a read while GitHub computes the verdict, with `mergeable` null or the `mergeable_state` `unknown`, keeps the last verdict and its head commit. Migration 29 adds the three columns, null on each row until its next read.
- Migration 30 gives each `agent_end` row an agent. Each row with no agent, from an end that removed its agent, gets a new `agent` row with its Repo, its harness, and its start time, and no tab, session, worktree, branch, or tab name. The rows with the same Repo, harness, start time, and end time came from one agent of a Project, so they share one new agent. The new agents get IDs after the newest agent, in the order of their ends. The migration drops the copies of the Repo, the harness, and the start of `agent_end`, adds `agent_end.done_at` with null in each row, adds the empty `agent_state` and `agent_resume` tables, and adds `pull_request.merged_at` with null in each row.
- Migration 36 adds `work.start_status` and `agent.project_id` with no value in each row, and `option.start` with 0 in each row. The next read of the options sets `start`. An agent that runs from before the migration has no `start_status`, so telemetry sets no started status for it.
- Migration 37 adds the `follow_up` table with no rows. The closing report of an agent that ended before it stays a text, and gives no follow-up.
- Migration 39 adds `action` and `start_agent` to `follow_up`. Older rows get `create` and 0.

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
    TEXT summary "the shortDescription of a GitHub Project or the description of a Linear Project"
    TEXT body "the readme of a GitHub Project or the content of a Linear Project"
  }
  blocked_by {
    INTEGER issue_id PK, FK
    INTEGER blocker_id PK, FK "the Issue that blocks issue_id"
  }
  issue ||--o{ blocked_by : "issue_id"
  issue ||--o{ blocked_by : "blocker_id"
  work {
    INTEGER id PK
    INTEGER agent_id FK
    INTEGER issue_id FK, UK "null for a request"
    TEXT request "the text of a request, else null"
    TEXT start_status "the issue.status at the start, as JSON, the JSON null for an Issue with no status, no value for a request and before migration 36"
  }
  agent ||--o{ work : "agent_id"
  issue |o--o| work : "issue_id"
  pull_request {
    INTEGER id PK
    TEXT github_repo "owner/name, unique with number"
    INTEGER number
    TEXT role "change, fix, or promotion"
    INTEGER work_id FK "set for a change PR or a fix PR, else null"
    INTEGER rung_id FK "set for a promotion PR, the rung that it promotes to"
    INTEGER opened_at
    TEXT head_sha
    INTEGER head_committed_at "the commit time of head_sha"
    TEXT state "open, closed, or merged, from GitHub"
    TEXT merge_sha "set only when merged"
    TEXT base_branch "the base branch from GitHub"
    TEXT merge_verdict "conflict, behind, or clear, from GitHub"
    TEXT merge_verdict_sha "the head commit of merge_verdict"
    INTEGER merged_at "the time of the merge from GitHub, null until telemetry reads it"
    INTEGER push_runs_read "1 when telemetry read each workflow run that the merge started, null for a merge before migration 35"
  }
  work |o--o{ pull_request : "work_id"
  rung |o--o{ pull_request : "rung_id"
  promotion_work {
    INTEGER pull_request_id PK, FK
    INTEGER work_id PK, FK "an Issue or request that the promotion PR carries"
  }
  pull_request ||--o{ promotion_work : "pull_request_id"
  work ||--o{ promotion_work : "work_id"
  check_run {
    INTEGER id PK
    INTEGER pull_request_id FK
    TEXT commit_sha "the head commit or the merge commit of the PR, unique with pull_request_id and name"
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
    INTEGER agent_id FK "the agent that posted the text, else null"
    TEXT author
    TEXT author_kind "person or bot"
    TEXT body
    INTEGER posted_at
  }
  pull_request |o--o{ comment : "pull_request_id"
  thread |o--o{ comment : "thread_id"
  issue |o--o{ comment : "issue_id"
  agent |o--o{ comment : "agent_id"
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
  delivery {
    INTEGER signal_id PK, FK
    INTEGER agent_id PK, FK "the agent that gets the signal"
    INTEGER finished "0 while the send runs, 1 when the harness has the fact"
  }
  signal ||--o{ delivery : "signal_id"
  agent ||--o{ delivery : "agent_id"
  workflow_run {
    INTEGER id PK
    TEXT source_id UK "the ID of the run in GitHub"
    TEXT github_repo "owner/name"
    TEXT workflow "the path of the workflow file, for example .github/workflows/deploy.yml"
    TEXT branch
    TEXT commit_sha "the head commit of the run"
    TEXT state "queued, running, passed, or failed, from the newest attempt"
    TEXT event "the event that started the run, null before migration 35"
    INTEGER attempt "the newest attempt that telemetry read"
    TEXT url "the link to the run on GitHub"
  }
  github_deployment {
    INTEGER id PK
    TEXT source_id UK "the ID of the deployment in GitHub"
    TEXT github_repo "owner/name"
    TEXT environment
    TEXT commit_sha
    TEXT state "the state of the newest status of the deployment, from GitHub"
  }
  required_check {
    INTEGER pull_request_id PK, FK
    TEXT name PK "the name of a check that the rules of the base branch require before the merge of the PR"
  }
  pull_request ||--o{ required_check : "pull_request_id"
  review_skip {
    TEXT github_repo PK
    INTEGER number PK
    INTEGER skipped_at "the time of the last skip"
  }
  review_agent {
    INTEGER agent_id FK, UK "the review agent"
    TEXT github_repo "owner/name of the PR that the agent reviews"
    INTEGER number
    INTEGER by_hand "1 for a review that the user started with lander review, 0 for a review of the queue"
  }
  agent ||--o| review_agent : "agent_id"
  promote_yes {
    INTEGER rung_id PK, FK "the rung that the user said yes to"
    TEXT commit_sha PK "the commit that can go to the rung"
    INTEGER said_at "the time of the yes"
  }
  rung ||--o{ promote_yes : "rung_id"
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
    INTEGER pid "the process whose start of a review agent of the PR runs"
  }
  qa_run {
    INTEGER id PK
    INTEGER work_id FK
    INTEGER rung_id FK
    TEXT commit_sha "the commit that is live on the rung, unique with work_id and rung_id"
    TEXT result "pass or fail"
    INTEGER reported_at "the time of the QA report"
    TEXT qa_check "the QA check that the rung named at the report, or null"
  }
  work ||--o{ qa_run : "work_id"
  rung ||--o{ qa_run : "rung_id"
  issue_project {
    INTEGER issue_id PK, FK
    INTEGER project_id PK, FK
    INTEGER position "the place of the Project in the order of the Tracker, 0 for the first"
    TEXT status_option "the option of the Status field of the GitHub Project item, as JSON with its ID and name, else null"
  }
  issue ||--o{ issue_project : "issue_id"
  project ||--o{ issue_project : "project_id"
  draft {
    INTEGER id PK
    INTEGER issue_id FK "the Issue of a draft of a title or a body, else null"
    INTEGER project_id FK "the Project of a draft of a summary or a body, else null"
    TEXT field "title, body, or summary"
    TEXT base "the text in the Tracker that the edit started from"
    TEXT text "the text of the user"
    INTEGER write_id FK, UK "the write that saves this text, null after a further change"
    INTEGER changed_at
  }
  issue |o--o{ draft : "issue_id"
  project |o--o{ draft : "project_id"
  write |o--o| draft : "write_id"
  issue_claim {
    INTEGER issue_id PK, FK "an Issue of a start that runs"
    INTEGER pid "the process whose start of an agent of the Issue runs"
  }
  issue ||--o| issue_claim : "issue_id"
  takeover_claim {
    TEXT github_repo PK "owner/name in lowercase"
    INTEGER number PK
    INTEGER pid "the process whose takeover of the PR runs"
  }
  merge_answer {
    INTEGER pull_request_id PK, FK "a change PR or a fix PR"
    TEXT answer "yes or no, from lander merge answer"
    INTEGER said_at "the time of the answer"
  }
  pull_request ||--o| merge_answer : "pull_request_id"
  merge_repo_yes {
    INTEGER repo_id PK, FK "the Repo whose every PR the user said yes to"
    INTEGER said_at "the time of the yes"
  }
  repo ||--o| merge_repo_yes : "repo_id"
  qa_check_run {
    INTEGER qa_run_id PK, FK "the QA report whose QA check ran"
    INTEGER exit_code "the exit code of the command, or null when it did not end"
    TEXT failure "timeout or launch, when the command did not end"
    INTEGER ran_at "the time when telemetry wrote the run"
  }
  qa_run ||--o| qa_check_run : "qa_run_id"
  agent {
    INTEGER id PK
    INTEGER repo_id FK
    TEXT harness "the name of the adapter that runs the agent"
    TEXT session "the ID of the session of the harness, null until the harness gives it"
    TEXT block "the ID of the Rex block of the tab of the agent, or of its last tab after its end"
    TEXT folder "the worktree of the agent"
    INTEGER started_at "the time of the start, null for an agent from before migration 4"
    TEXT branch "the branch that Lander made for the worktree of the agent, else null"
    TEXT tab_name "the name of the Rex tab that Lander chose at the start, else null"
    INTEGER project_id FK "the Project of a Project start, else null"
  }
  repo ||--o{ agent : "repo_id"
  project |o--o{ agent : "project_id"
  agent_end {
    INTEGER id PK
    INTEGER agent_id FK "the agent that ended"
    INTEGER issue_id FK "an Issue of the agent for an end that is not at done, null for done and upgrade"
    INTEGER ended_at "the time of the end"
    TEXT reason "closed or deleted for an end of telemetry, by_hand for an end of the user, done for lander end at done, upgrade for migration 26"
    TEXT report "the closing report of a done end"
    INTEGER cleaned_at "when telemetry cleaned up the tab, the worktree, and the branch of an agent that ended at done or at the upgrade"
    INTEGER done_at "when the Issue was done, for an Issue in a final stage at an end by hand, else null"
  }
  agent ||--o{ agent_end : "agent_id"
  issue |o--o{ agent_end : "issue_id"
  agent_state {
    INTEGER id PK
    INTEGER agent_id FK
    INTEGER at "the time when telemetry saw the state"
    TEXT kind "turn, waiting, needs_you, or unobserved"
    TEXT reason "question, permission, auth, stuck, or lost for needs_you, else null"
    TEXT stage "the name of the stage of the line that decided the state, else null"
  }
  agent ||--o{ agent_state : "agent_id"
  agent_resume {
    INTEGER id PK
    INTEGER agent_id FK
    INTEGER at "the time of the move to the new tab"
    TEXT started_by "user or telemetry"
  }
  agent ||--o{ agent_resume : "agent_id"
  write {
    INTEGER id PK
    TEXT source_id UK "edit:<UUID>, create:<UUID>, delete:<UUID>, or the ID of a write that telemetry derives"
    INTEGER issue_id FK "the Issue of the write, null for a create that is not done and for each write of a Project"
    INTEGER project_id FK "the Project of the delete of a Project or of an edit of its summary or body, else null"
    INTEGER repo_id FK "the Repo of a create, else null"
    TEXT tracker "the Tracker of a create, else null"
    TEXT source "the source of a create, else null"
    TEXT field "the field that the write changes, issue for a create or the delete of an Issue, or project for the delete of a Project"
    TEXT kind "set, add, remove, create, or delete"
    TEXT base "the stored value of the field when the write was made, or the links that a delete drops, as JSON"
    TEXT value "the new value, the fields of a create, or the IDs of the re-wire writes of a delete, as JSON"
    INTEGER made_at
    INTEGER sent_at "the time that telemetry first sent the write, else null"
    INTEGER settled_at "the time of the outcome, null while the write is pending"
    TEXT outcome "done, skipped, or failed, from the answer of the Tracker"
    TEXT reason "why the write was skipped or failed"
  }
  issue |o--o{ write : "issue_id"
  project |o--o{ write : "project_id"
  repo |o--o{ write : "repo_id"
  issue {
    INTEGER id PK
    INTEGER repo_id FK
    TEXT tracker "github or linear"
    TEXT source "the GitHub repository or the Linear team of the Issue"
    TEXT source_id "the ID in the Tracker, unique with tracker"
    TEXT key "the ID that the Tracker shows, for example DATA-123"
    TEXT title
    TEXT body
    TEXT url
    TEXT state "open or closed, from the Tracker"
    TEXT status "the GitHub issue status or the Linear workflow state, as JSON with its ID and name, null for a GitHub Issue with no status"
    REAL status_position "the place of the status in the order of its Tracker, null with no status and until the first read after migration 34"
    TEXT phase "triage, backlog, planned, started, completed, cancelled, or duplicate, from the Tracker, null until the first read after migration 34"
    TEXT labels "a JSON array of the label names, from the Tracker"
    INTEGER parent_id FK "the parent of the Issue, when the parent has a row in a Repo of the config, else null"
    TEXT assignees "a JSON array of the people assigned, each with its ID and name, one at most for Linear"
    TEXT milestone "the GitHub milestone or the Linear project milestone, as JSON with its ID and name, else null"
    INTEGER priority "the Linear priority from 0 to 4, null for GitHub"
    INTEGER estimate "the Linear estimate, the number that Linear stores, null for GitHub and for no estimate"
    TEXT due_date "the Linear due date as YYYY-MM-DD, else null"
  }
  repo ||--o{ issue : "repo_id"
  issue |o--o{ issue : "parent_id"
  option {
    INTEGER id PK
    TEXT tracker "github or linear"
    TEXT source "the GitHub repository or the Linear team, or for a team its key"
    TEXT kind "label, person, milestone, project, status, estimate, a value of the estimate scale of a Linear team, or team, a Linear team of the workspace that a Linear Issue can move to"
    TEXT parent "the ID in the Tracker of the Project of a Status option of a GitHub Project or of a Linear milestone, else null"
    TEXT source_id "the ID of the value in the Tracker, or for an estimate the number that Linear stores"
    TEXT name "the name of the value, or for an estimate its label, for example M"
    INTEGER start "1 on the one status of the source that Lander sets at a start, else 0"
  }
  follow_up {
    INTEGER id PK
    INTEGER issue_id FK "the Issue that the agent worked on"
    INTEGER agent_id FK "the agent that left the work open"
    TEXT title "the title of the Issue that it proposes"
    TEXT body "what is open"
    INTEGER write_id FK, UK "the last create of its Issue, null before the first"
    INTEGER dismissed_at "when the user dismissed it, else null"
    TEXT action "create or start, as the agent proposed"
    INTEGER start_agent "1 if the user chose to start an agent on the last create, else 0"
  }
  issue ||--o{ follow_up : "issue_id"
  agent ||--o{ follow_up : "agent_id"
  write |o--o| follow_up : "write_id"
  workflow_rerun {
    INTEGER id PK
    INTEGER workflow_run_id FK
    INTEGER attempt "the failed attempt that the user saw"
    INTEGER made_at
    INTEGER sent_at "when telemetry began the send"
    INTEGER accepted_at "when GitHub accepted the request"
    INTEGER settled_at "when telemetry recorded the outcome"
    TEXT outcome "done, skipped, or failed, null while pending"
    TEXT reason "why the request was skipped or failed"
  }
  workflow_run ||--o{ workflow_rerun : "workflow_run_id"
  signal {
    INTEGER id PK
    TEXT source_id UK "the ID of the change, so a second write changes nothing"
    INTEGER observed_at
    INTEGER pull_request_id FK
    INTEGER issue_id FK
    TEXT origin "GitHub, Linear, or Lander"
    TEXT fact "what happened"
    TEXT action "the next step, or null for no delivery"
    TEXT url
    INTEGER wait_rung_id FK "the rung that the merge commit waits for, for a fact of the wait, or null for a change"
    TEXT step "the step of the Lifecycle that the signal stands under"
    TEXT head_sha "the head commit for delivery, or null"
  }
  pull_request |o--o{ signal : "pull_request_id"
  issue |o--o{ signal : "issue_id"
  rung |o--o{ signal : "wait_rung_id"
```

## Stages

`stage` in `src/core/stage.ts` is a pure function. It gives the stage of an Issue or request, with its reason, from the rows that `readWorkRows` reads. The stages `merged` and `qa-passed` also give the merge commit, its PR, and the rung that the commit climbs to next. The stage `qa` gives the merge commit, its PR, and the rung where the commit waits for its QA report. The stage `qa-check` gives them too, with the command and the `qa_run` ID of the QA check that waits for its run. An Issue that no agent has has no `work` row. For such an Issue, `readIssueRows` reads only its blockers, and `stage` gives `ready` or `blocked`.

The newest change PR or fix PR of the Issue or request decides the stage. "Newest" sorts by `opened_at`, then by `id`. The merge commit of that PR climbs the rungs. A new fix PR is the newest PR, so the Issue or request goes back before the first rung. After the fix merges, its merge commit starts the climb again at the first rung, and the wait for the workflow runs of its merge starts again.

The workflow runs that the merge started are the `workflow_run` rows of the merge commit with the event `push`. A failed one decides the stage at once, before each stage of the climb, so its agent acts on it, and the climb stops while any of them is failed. It goes on when a new attempt of each failed run starts, or when a fix PR merges. A run that waits holds back only the final stages, because one run can deploy to each rung and wait for an approval between them, so the climb and the run would wait for each other.

An open PR whose `merge_verdict` is `conflict` or `behind` cannot merge with its base branch, so its stage comes before CI, and GitHub runs no workflow on a PR with a conflict. A push keeps the verdict of the head before it until GitHub judges the new head.

CI passed when each check that counts passed on the head commit. The `required_check` rows of the PR count, also a check with no run on the head commit. A PR whose base branch requires no check has no `required_check` row, and it counts each `check_run` and each `workflow_run` of its head commit, because `gh pr merge --auto` merges such a PR at once.

A review thread has an answer when it is resolved, or when the agent answered the last comment of another author: `head_committed_at` is after that comment, or a comment of the agent is after it, or both. Only the `pull_request.state` that GitHub gives moves an Issue or request to merged. A `promote_yes` row, a `merge_answer` row, and a `merge_repo_yes` row change no stage.

| Stage | `kind` | Example reason | Rows that cause it |
|---|---|---|---|
| blocked | `blocked` | blocked by #12 | The Issue has no `work` row, or its `work` row has no `pull_request`. A `blocked_by` row names a blocker Issue that is open and has no merged `pull_request`. The `blockers` of the stage give each such blocker, oldest first. |
| ready | `ready` | no agent yet | The Issue has no `work` row, and no blocker holds it. |
| started | `started` | the agent has opened no PR | The `work` row has no `pull_request`, and no blocker holds it. Or its newest `pull_request` is closed with no merge, with the reason `PR 12 closed with no merge`. |
| conflict | `conflict` | conflicts with develop | The newest `pull_request` is open, and its `merge_verdict` is `conflict`. Its `base_branch` gives the reason. |
| behind | `behind` | behind develop, and the Repo requires an up-to-date branch | The newest `pull_request` is open, and its `merge_verdict` is `behind`. Its `base_branch` gives the reason. |
| CI | `ci` | waiting for CI: check `test` is running | The newest `pull_request` is open, and its `merge_verdict` is `clear` or null. A check that counts is queued, running, or failed, or a `required_check` has no `check_run` of the head commit. |
| in review | `in-review` | waiting for an answer to greptile-apps[bot] | The newest `pull_request` is open, its `merge_verdict` is `clear` or null, and CI passed. An open `thread` waits for an answer. The author of its last comment from another author gives the reason. |
| mergeable | `mergeable` | approved by alice | The newest `pull_request` is open, by its `merge_verdict` GitHub does not find that it conflicts with its base branch or is behind it, CI passed, and each `thread` has an answer. The last `review` of each author gives the reason, because GitHub can wait for an approval. |
| merged | `merged` | waiting for dev | The newest `pull_request` is merged. The first rung has no `deployment` of its merge commit. |
| QA on a rung | `qa` | live on dev, waiting for the QA report | A `deployment` puts the merge commit on the rung, and no `qa_run` of the `work` row has that rung and commit. QA passed on each rung before it. |
| QA check | `qa-check` | QA passed on dev, waiting for the QA check | A `qa_run` of the merge commit passed on the rung and names a `qa_check`, and it has no `qa_check_run`. QA passed on each rung before it. |
| QA failed | `qa-failed` | QA failed on dev, waiting for a fix PR | A `deployment` puts the merge commit on the rung, and its `qa_run` failed, or its `qa_check_run` has an exit code other than 0 or a failure, with a reason such as `the QA check failed on dev with exit code 2, waiting for a fix PR`. QA passed on each rung before it. |
| QA passed on a rung | `qa-passed` | QA passed on dev, waiting for prod | A `qa_run` of the merge commit passed on the rung, and its `qa_check_run` exited with 0 when it names a `qa_check`. The next rung has no `deployment` of the merge commit. |
| CI after the merge | `merge-ci` | workflow `.github/workflows/release.yml` failed on the merge commit | The newest `pull_request` is merged. A push run of its merge commit failed, in any part of the climb. Or the merge commit is at the end of its climb, and a push run is queued or running, or `push_runs_read` is 0, with a reason such as `waiting for CI on the merge commit: workflow .github/workflows/release.yml is running` or `waiting for the workflow runs that the merge starts`. The board shows it with the words of the stage CI. |
| landed | `landed` | QA passed on prod | Each rung has a `deployment` and a passed `qa_run` of the merge commit, the last rung included, and each such `qa_run` that names a `qa_check` has a `qa_check_run` that exited with 0. Each push run of the merge commit passed, and `push_runs_read` is not 0. |
| no QA rungs | `no-qa-rungs` | merged, and the Repo has no QA rungs | The newest `pull_request` is merged, and the Repo has no `rung` rows. Each push run of the merge commit passed, and `push_runs_read` is not 0. |
