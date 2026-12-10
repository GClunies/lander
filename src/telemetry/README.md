# telemetry

The background process that polls GitHub and Linear, stores each signal in SQLite, and delivers each signal to its mission.

`lander telemetry` starts the process. The process listens on `~/.local/share/lander/telemetry.sock`, so only one process runs. A second start prints "Telemetry runs already." and stops. The process writes to `~/.local/share/lander/lander.db`.

Each minute, telemetry reads the Issues of each Repo of the config, and then each PR of the `pull_request` table.

## Issues

`config.toml` gives the GitHub repositories and the Linear teams of each Repo. `docs/configuration.md` gives the keys.

- `tracker.ts` holds `TrackerIssue`, the one shape of an Issue from GitHub or from Linear.
- `github-issues.ts` reads the open Issues of a GitHub repository with the GraphQL API: the native blocked-by links, the first Project of the Issue, and the PRs that close the Issue.
- `linear.ts` is the client of Linear. It uses the Linear SDK with the API key that `linear auth token` gives, so telemetry uses the sign-in of the user. After Linear says that a rate limit is used up, the client sends no request until the reset.
- `linear-issues.ts` reads the open Issues of a Linear team: the blocking relations, the Project, and the GitHub PRs that Linear attaches to the Issue.
- `issues.ts` writes a `repo` row for each Repo, and a `project`, `issue`, and `blocked_by` row for each fact. An Issue that was open, and that its source no longer gives as open, closed or moved, so telemetry reads it again by its ID.
- A PR links to its Issue only by typed data: the closing reference of GitHub, or a PR attachment of Linear with the link kind `closes`. If the Issue has a payload, telemetry writes the PR as a change PR of the payload, and then follows the PR.

Each row that changed gets one `signal` row, so a poll that sees no change writes nothing. A blocker that has no row blocks nothing: it is in no source of the config, or it closed before telemetry saw it.

## PRs

- `github.ts` is the client. It uses the token of the gh CLI and sends one request at a time. A GET sends the ETag of the last response, so an answer with no change is a 304, and GitHub does not count it against the rate limit. When GitHub says that the rate limit is used up, telemetry waits until the reset.
- `shapes.ts` holds the shape of each response. The client parses each response one time into its shape. A response that does not fit gives a warning, and the poll goes on.
- `pull-request.ts` writes each fact as a row: the state and the merge of the PR, the check runs of its head commit, its reviews, review threads, and comments, and the workflow runs and the GitHub deployments of its head commit and its merge commit. Each row that changed gets one `signal` row, so a poll that sees no change writes nothing.

## Doctor

`lander doctor` runs the checks of `doctor.ts`. It prints one line for each fault, with the command that repairs it. It exits with 0 when it finds no fault, and with 1 when it finds one. It checks these things:

- The program of the command of the mission harness and of the chat is on the `PATH`. Lander does not run the program.
- `gh auth status --no-refresh` says that gh is signed in to github.com.
- `linear auth token` gives an API key, if a Repo names a Linear team. Telemetry reads Linear with the same command. The command only reads the key, and the doctor does not print it.
- `rex --autostart=false server status` says that the Rex server runs.
- A process listens on `telemetry.sock`. Telemetry uses the same test at its start.
- The `.lander.toml` of each Repo exists and loads.

`missionFaults` runs the same checks for the harness and the Repo of one mission. A mission starts only when it finds no fault.

## Recordings

The tests use recorded responses in `tests/telemetry/recordings`. No test calls the network.

- `bun run record:github <owner/name> <number>` records the responses of one PR.
- `bun run record:issues github <owner/name>` and `bun run record:issues linear <team>` record the open Issues of one source, and the closed Issues that block them. A Linear recording has neutral text in place of each title, body, Project name, and Linear URL, because the Linear data of the user is private.
