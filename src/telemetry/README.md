# telemetry

The background process that polls GitHub and Linear, stores each signal in SQLite, and delivers each signal to its mission.

`lander telemetry` starts the process. The process listens on `~/.local/share/lander/telemetry.sock`, so only one process runs. A second start prints "Telemetry runs already." and stops. The process writes to `~/.local/share/lander/lander.db`.

Each minute, telemetry reads each PR of the `pull_request` table from GitHub:

- `github.ts` is the client. It uses the token of the gh CLI and sends one request at a time. A GET sends the ETag of the last response, so an answer with no change is a 304, and GitHub does not count it against the rate limit. When GitHub says that the rate limit is used up, telemetry waits until the reset.
- `shapes.ts` holds the shape of each response. The client parses each response one time into its shape. A response that does not fit gives a warning, and the poll goes on.
- `pull-request.ts` writes each fact as a row: the state and the merge of the PR, the check runs of its head commit, its reviews, review threads, and comments, and the workflow runs and the GitHub deployments of its head commit and its merge commit. Each row that changed gets one `signal` row, so a poll that sees no change writes nothing.

`mission.ts` starts a mission: it makes the worktree, starts the harness through the harness contract with the first prompt, and writes the `mission` row and the `payload` row. It also watches the status of a mission. The board and `lander mission start` use it too.

`supervise.ts` keeps each mission that runs informed. It watches the status of each mission through the harness contract. While the status is working or idle, it delivers each new signal of the payload in one message, with one fact and its link on each line. It writes the `delivery` rows before the delivery, so no signal goes to a mission two times. When a mission starts to need the user, telemetry sends one notification. `notify.ts` sends it to the Notification Center of macOS with `osascript`, unless the channel is `"none"` or the time is in the quiet time. When a mission is lost, telemetry resumes it one time by itself, unless `auto_resume` is false, and then delivers the signals that it missed. With an `auto_start_label`, telemetry starts an auto mission for each labeled Issue that no Issue blocks, oldest first, while fewer than `max_auto_missions` auto missions run. Telemetry reads the missions again after each poll, and after each commit of another process, for example a mission start on the board.

`bun run record:github <owner/name> <number>` records the responses of one PR in `tests/telemetry/recordings`. The tests use these recordings. No test calls the network.
