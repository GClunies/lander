# telemetry

The background process that polls GitHub and Linear, stores each signal in SQLite, and delivers each signal to its mission.

The board starts the process in the background when it does not run, and `lander telemetry` runs it in the foreground. The process listens on `~/.local/share/lander/telemetry.sock`, so only one process runs. A second start prints "Telemetry runs already." and stops. The process writes to `~/.local/share/lander/lander.db`.

## The process

The folder `process` holds the process of telemetry:

- `run.ts` claims the socket and polls until the process stops. Before each poll, it keeps `telemetry.log` under its limit. First it ends each auto start that the process before it interrupted.
- `stop.ts` holds the stop. On SIGTERM or SIGINT, telemetry starts no new poll, no new delivery, and no new mission start. It waits up to 30 seconds for each delivery, auto start, and resume that runs, and then it exits with 0. It also stops the status watch of each mission and waits until each watch ends, so it leaves no process of a watch. A second signal, or the end of the 30 seconds, stops it at once with the exit code 1. Telemetry prints its first line only after it handles these signals.
- `socket.ts` holds the claim of the socket. The claim holds the write lock of the database, so two processes that start at the same time take turns. On each connection, the process writes one JSON line with its process ID and its build. When the stop starts, the process writes a second JSON line with each step that the stop waits for. `connectTelemetry` reads these lines.
- `build.ts` holds the build of the binary. `scripts/build.ts` replaces the module with a hash of each file under `src` and `skills`, of `bun.lock`, of `package.json`, and of `scripts/build.ts`. The build stops with an error when one of these patterns finds no file.
- `background.ts` holds the start of the board and its watch. The board starts its own binary as `lander telemetry` in a new session, with no input, and with its output at the end of `telemetry.log`. The board keeps one connection to the socket. When the connection closes, the board connects again, and when no process answers, it starts telemetry again one time. When telemetry of another build answers, the board sends SIGTERM to it one time. After that process stops, the board starts telemetry of its own build. The watch gives the state of telemetry to the board: waiting, runs, restarting, other build, or failed with the reason and the log.

`lander telemetry status` and `lander telemetry stop` in `src/cli/telemetry.ts` get the process ID from the socket. `status` also gives the build of the process, and the build of the binary when the two are not the same. `stop` sends SIGTERM, prints each step that the stop waits for, and waits until the connection closes.

Each minute, telemetry reads `config.toml` and the `.lander.toml` of each Repo again when one of their texts changed, with `followConfig`, so a Repo or a rung that the agent of the user adds needs no restart. Then it reads the Issues of each Repo of the config, then each PR of the `pull_request` table, and then the rungs of each merged payload. Then it sets the `status` of each rung where a merge commit got live on its Issue, and it closes the Issue of each landed payload that GitHub or Linear did not close.

## Issues

`config.toml` gives the GitHub repositories and the Linear teams of each Repo. `docs/configuration.md` gives the keys.

The folder `tracker` holds the reads and the writes of both Trackers:

- `tracker.ts` holds `TrackerIssue`, the one shape of an Issue from GitHub or from Linear.
- `github-issues.ts` reads the open Issues of a GitHub repository with the GraphQL API: the labels, the native blocked-by links, the first Project of the Issue, and the PRs that close the Issue.
- `linear.ts` is the client of Linear. It uses the Linear SDK with the API key that `linear auth token` gives, so telemetry uses the sign-in of the user. It also checks the sign-in of linear for `lander doctor` with the same command. After Linear says that a rate limit is used up, the client sends no request until the reset.
- `linear-issues.ts` reads the open Issues of a Linear team: the labels, the blocking relations, the Project, and the GitHub PRs that Linear attaches to the Issue.
- `issues.ts` writes a `repo` row for each Repo, and a `project`, `issue`, and `blocked_by` row for each fact. The `issue` row holds the names of the labels of the Issue, so `auto_start_label` finds the Issue. An Issue that was open, and that its source no longer gives as open, closed or moved, so telemetry reads it again by its ID. Telemetry also reads a closed Issue again while its payload is not in a final stage, so a fix PR links to it.
- A PR links to its Issue only by typed data: the closing reference of GitHub, or a PR attachment of Linear with the link kind `closes`. If the Issue has a payload, telemetry writes the PR as a PR of the payload, and then follows the PR. The PR is a fix PR when the payload has a merged PR already, else a change PR.
- `write.ts` holds the writes of Lander to a Tracker. It closes the Issue of each landed payload that GitHub or Linear did not close, and it sets the `status` of a rung on the Issue of each payload whose merge commit is live on that rung: the workflow state of the Linear team, or the option of the Status field in each open GitHub Project of the Issue that has it, with the exact name. When the payload of a GitHub Issue with such a status is landed, it sets the status "Done" on the Issue, open or closed. A signal records each write, so it happens one time: an Issue that the user opens again stays open, and a status that a person sets later stays. A write that fails gives a warning, and the next poll tries again.
- `statuses.ts` reads the statuses of each Linear team and of each open GitHub Project that is linked to a GitHub repository, so `lander doctor` reports each `status` of a rung that the Tracker does not have, and each GitHub Project with a `status` and no "Done".

Each row that changed gets one `signal` row, so a poll that sees no change writes nothing. A blocker that has no row blocks nothing: it is in no source of the config, or it closed before telemetry saw it.

## PRs

- `github.ts` is the client. It uses the token of the gh CLI and sends one request at a time. It also checks the sign-in of gh for `lander doctor`. A GET sends the ETag of the last response, so an answer with no change is a 304, and GitHub does not count it against the rate limit. When GitHub says that the rate limit is used up, telemetry waits until the reset.
- `shapes.ts` holds the shape of each response. The client parses each response one time into its shape. A response that does not fit gives a warning, and the poll goes on.
- `pull-request.ts` writes each fact as a row: the state and the merge of the PR, the check runs of its head commit, its reviews, and the workflow runs and the GitHub deployments of its head commit and its merge commit. One GraphQL request reads the texts of the PR (its body, its comments, and its review threads with their comments) and the checks that GitHub requires before its merge. A text that the account of the gh CLI wrote on the PR of a mission, after the start of the mission, is a text of that mission. Each row that changed gets one `signal` row, so a poll that sees no change writes nothing. Lander follows a PR with one row, whatever the case of the name of its GitHub repository, because GitHub ignores that case.
- A merge can make a payload ready: the payload has no PR, the Issue of the PR blocks its Issue, and no other Issue blocks it now. For each such payload, the merge writes one more signal on the Issue of the payload, so its mission gets the fact that the payload is ready.

## Rungs

`rungs.ts` follows each merged payload up the rungs of its Repo. `docs/configuration.md` gives the strategies of a rung.

- It writes one `rung` row for each rung of the `.lander.toml` of each Repo.
- It finds each open PR from the branch `from` to the branch `to` of a rung with the `pull_request` kind, and writes it as a promotion PR. It links the promotion PR to each payload whose merge commit is in the commits of the PR. Then `pull-request.ts` follows the promotion PR as a change PR.
- While a merge commit waits for a rung, it checks each `live` strategy of the rung, with one GitHub request at a time. When each one holds, it writes a `deployment` row and a signal for the mission.

Lander does no promotion itself. When a merge commit can go to a rung with a promotion, telemetry writes that fact for the mission, and the mission does the promotion.

## Missions

`launch.ts` is the one start of each kind of mission. It runs `missionFaults` of `doctor.ts`, and a fault stops the start before it makes anything. Then it makes the worktree, starts the harness of `mission.harness` through the harness contract, and writes the `mission` row and the rows of its subject. Each `git worktree add` holds the lock of its Repo with `lockf`, so the board, `lander mission start`, and telemetry never add two worktrees to one repo at the same time. `endInterruptedStarts` runs when telemetry starts. An auto mission with a tab and no session is a start that the stop of the process before it interrupted. It closes the tab of each such mission, and it removes the rows of the mission, so the auto start runs again.

`mission.ts` prepares the start of a mission for an Issue, a request, a Project, or a PR, with the first prompt of `prompt.ts`, which states the promotion and the QA that the team prefers on each rung, and the QA report that Lander needs. A Project mission has one payload for each open Issue of the Project that no mission has. A PR mission takes over an open PR of a GitHub repository of a Repo: the start reads the PR from GitHub one time, refuses a PR that Lander follows already, a closed or merged PR, a PR whose head repository GitHub does not give, and a promotion PR of a rung of the Repo, and reads each fact of the head of the PR that a poll reads. Then `takeOver` of `pull-request.ts` writes the PR as the change PR of its one payload, with its signal and those facts, in the transaction of the payload, so the first reconcile of telemetry sees the CI and the review threads of the PR. A PR that Lander starts to follow during the start fails the start. Its first prompt gives the head branch of the PR, and the mission brings that branch into the worktree. When the gate `start_project` of the Repo is `"ask"`, `prepareMission` gives the question that the board and `lander mission start` ask before the start. `watchMissions` watches the status of each mission that runs, for the board and for telemetry. `goToMission` moves the focus to the tab of a mission. When its caller tells that the mission is lost, it resumes the mission in a new tab first.

`plan.ts` starts a plan mission. It opens the tab in a worktree of the Repo at its HEAD with no branch, one for each Issue and each Project, with the plan skill of the harness, and writes the `mission` row and the `plan` row. A plan mission has no payload, so telemetry delivers no signal to it.

`supervise.ts` keeps each mission that runs informed. Each reconcile first writes the fact of each PR that is mergeable, with `recordMergeableFacts` of `src/core/merge.ts`. A PR of a Repo with the merge gate `ask` gets the fact only after the yes of the user on the board. Then it writes the fact of each merge commit that can go to its rung, and the mergeable fact of each promotion PR, with `recordPromoteFacts` of `src/core/promote.ts`. It watches the status of each mission through the harness contract. While the status is working or idle, it delivers each new signal of the payload in one message. Each line has the ID of the signal, the fact, and its link. `deliverSignals` of `src/core/mission.ts` writes the `delivery` rows with `finished = 0` before the send, and finishes them after the harness has the fact. So a stop during a delivery loses no signal. The next process sends the fact again, and the line says that it can be a repeat. When a mission starts to need the user, telemetry sends one notification. `notify.ts` sends it to the Notification Center of macOS with `osascript`, unless the channel is `"none"` or the time is in the quiet time. When a mission is lost, telemetry resumes it one time by itself, unless `auto_resume` is false, and then delivers the signals that it missed. With an `auto_start_label`, telemetry starts an auto mission for each labeled Issue that no Issue blocks, oldest first, while fewer than `max_auto_missions` auto missions run. It starts one auto mission at a time, because a start writes the `mission` row that counts its slot only after its tab opens. Telemetry reads the missions again after each poll, and after each commit of another process, for example a mission start on the board.

## Review queue

`review/poll.ts` reads the open PRs of each GitHub repository of the config with the GraphQL API: the title, the author, the user and the teams that each PR asks for a review, the time of the latest submitted review of the signed-in user, and the changed paths. The row of a PR that the signed-in user opened has `mine`. A PR that closed loses its row. With `enabled = false`, it reads only each repository with a review by hand that runs. `src/core/review-queue.ts` gives the order of the queue and the reviews by hand that run from the rows and the rules of the config.

`review/by-hand.ts` holds `lander review`. It refuses a text that is not a PR, with `pullRequestNamed` of `github.ts`, which `lander mission start --pr` also uses, and a PR of a GitHub repository that no Repo names. For a PR whose review mission runs, it gives that mission, so the board goes to its tab. Else it reads the PR with GraphQL, refuses a PR that GitHub does not have and a closed or merged PR, writes the `review_candidate` row of the PR, and starts a review by hand.

`review/mission.ts` starts a review mission for one PR: a worktree at the HEAD of the Repo, a new session in a new Rex tab with the review skill of the harness, and the first prompt. A review of the queue then closes the tab of the review of the queue before it, so each review starts with a fresh context. A review by hand closes no tab. Each start claims its PR with a `review_claim` row before the tab opens, and removes the claim when the `mission` row is written or the start fails. So a second start of the PR during the first one fails with the reason, and starts no second mission. With the gate `post_review = "ask"`, the mission posts nothing before the yes of the user, and `giveYes` delivers that yes as a fact. The review mission of the PR on the line and each review by hand that runs get the notification of a stop and the resume of a lost mission as each mission does.

## Doctor

`lander doctor` runs the checks of `doctor.ts`. It prints one line for each fault, with the command that repairs it. It exits with 0 when it finds no fault, and with 1 when it finds one. It checks these things:

- The program of the command of the mission harness is on the `PATH`. Lander does not run the program.
- `gh auth status --no-refresh` says that gh is signed in to github.com.
- `linear auth token` gives an API key, if a Repo names a Linear team. Telemetry reads Linear with the same command. The command only reads the key, and the doctor does not print it.
- `rex --autostart=false server status` says that the Rex server runs.
- A process listens on `telemetry.sock`. Telemetry uses the same test at its start. The repair is `lander`.
- The `.lander.toml` of each Repo exists and loads.
- The `status` of each rung names a workflow state of each Linear team of the Repo, and an option of the Status field of at least one open GitHub Project that is linked to each GitHub repository of the Repo, through `tracker/statuses.ts`. Each of these Projects with an option of a `status` has the option "Done". A Tracker that is not signed in has only its sign-in fault, so the check reads none of its statuses. A read that fails is a fault with the repair of the sign-in.
- The mission harness reads the shared skill folder of each skill of its table. The adapter declares which shared folders its harness reads, and the fault gives the command that repairs it. A harness that reads a shared folder only through a folder of its own gives one note for that folder, with a command that shows the folder and the repair command. Lander reads no folder of a harness. A note does not change the exit code.

`missionFaults` runs the same checks, except the checks of the skills and of the statuses, for the harness and the Repo of one mission. A mission starts only when it finds no fault.

## Recordings

The tests use recorded responses in `tests/telemetry/recordings`. No test calls the network.

- `bun run record:github <owner/name> <number>` records the responses of one PR.
- `bun run record:reviews <owner/name> [<number>...]` records the open PRs of one public GitHub repository for the review queue, and the read of a review by hand for each number. It records no private repository.
- `bun run record:issues github <owner/name>` and `bun run record:issues linear <team>` record the open Issues of one source, and the closed Issues that block them. A Linear recording has neutral text in place of each title, body, label name, Project name, and Linear URL, because the Linear data of the user is private.
