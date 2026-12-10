# telemetry

The background process that polls GitHub and Linear, stores each signal in SQLite, and delivers each signal to its mission.

`lander telemetry` starts the process. The process listens on `~/.local/share/lander/telemetry.sock`, so only one process runs. A second start prints "Telemetry runs already." and stops. The process writes to `~/.local/share/lander/lander.db`.

Each minute, telemetry reads each PR of the `pull_request` table from GitHub:

- `github.ts` is the client. It uses the token of the gh CLI and sends one request at a time. A GET sends the ETag of the last response, so an answer with no change is a 304, and GitHub does not count it against the rate limit. When GitHub says that the rate limit is used up, telemetry waits until the reset.
- `shapes.ts` holds the shape of each response. The client parses each response one time into its shape. A response that does not fit gives a warning, and the poll goes on.
- `pull-request.ts` writes each fact as a row: the state and the merge of the PR, the check runs of its head commit, its reviews, review threads, and comments, and the workflow runs and the GitHub deployments of its head commit and its merge commit. Each row that changed gets one `signal` row, so a poll that sees no change writes nothing.

`lander doctor` runs the checks of `doctor.ts`. It prints one line for each fault, with the command that repairs it. It exits with 0 when it finds no fault, and with 1 when it finds one. It checks these things:

- The program of the command of the mission harness and of the chat is on the `PATH`. Lander does not run the program.
- `gh auth status --no-refresh` says that gh is signed in to github.com.
- `rex --autostart=false server status` says that the Rex server runs.
- A process listens on `telemetry.sock`. Telemetry uses the same test at its start.
- The `.lander.toml` of each Repo exists and loads.

`missionFaults` runs the same checks for the harness and the Repo of one mission. The mission start calls it, and starts no mission while there is a fault.

`bun run record:github <owner/name> <number>` records the responses of one PR in `tests/telemetry/recordings`. The tests use these recordings. No test calls the network.
