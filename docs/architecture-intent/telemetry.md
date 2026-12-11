# Telemetry

- `ARCH-TELEMETRY-001` Telemetry gives the new signals of a mission to its adapter in one message at a time, in the order that it saw them, and it gives the next message when `deliver` returns, so a signal that comes while a turn of the mission runs goes to the mission in that turn.
- `ARCH-TELEMETRY-002` A step of a poll that reads GitHub after it reads a payload or a PR reads that row again in the transaction of its write, and it writes nothing for a row that the cleanup of a failed start removed in that time.
- `ARCH-TELEMETRY-003` Telemetry writes one JSON line with its process ID and its build on each connection to `telemetry.sock`, and `scripts/build.ts` makes the build a hash of each file under `src` and `skills`, of `bun.lock`, of `package.json`, and of `scripts/build.ts`, so two binaries of the same code have the same build.
- `ARCH-TELEMETRY-004` The claim of `telemetry.sock` holds the write lock of the database, so two processes that start at the same time take turns, also when a stopped process left its socket file.
- `ARCH-TELEMETRY-005` The board keeps one connection to `telemetry.sock` open while telemetry runs, and the close of the connection tells the board that telemetry stopped.
- `ARCH-TELEMETRY-006` Before the board starts telemetry again, it connects to the socket again, so it starts nothing when another process answers, and nothing while the board process exits.
- `ARCH-TELEMETRY-007` The board starts telemetry as its own binary in a new session, with no input and with its output and its warnings at the end of `telemetry.log`, so no terminal and no exit of the board stops telemetry.
- `ARCH-TELEMETRY-008` `lander telemetry status` and `lander telemetry stop` get the process ID from `telemetry.sock`, so no file holds a process ID.
- `ARCH-TELEMETRY-009` `scripts/build.ts` stops with an error when a pattern of the files of the build finds no file, so a glob that matches nothing cannot give each binary the same build.
- `ARCH-TELEMETRY-010` When telemetry starts to stop, it writes one JSON line with each step that the stop waits for on each connection to `telemetry.sock`, also on a later connection, and `lander telemetry stop` prints the steps of that line.
- `ARCH-TELEMETRY-011` Telemetry prints its first line of output only after it handles SIGTERM and SIGINT, so each stop signal after that line gets the clean stop.
- `ARCH-TELEMETRY-012` The board sends SIGTERM to the process ID of telemetry of another build one time, and it starts its own telemetry only after the connection to that process closes.
- `ARCH-TELEMETRY-013` A stop of telemetry stops the status watch of each mission, and telemetry exits only after each watch ends, so it leaves no process of a watch.
- `ARCH-TELEMETRY-014` Telemetry delivers each fact at least one time and marks a fact whose earlier delivery did not finish as a possible repeat, because exactly one time is not possible when the harness does not help: telemetry that stops during `deliver` cannot know whether the harness got the fact.
