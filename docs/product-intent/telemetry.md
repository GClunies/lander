# Telemetry

- `PROD-TELEMETRY-001` `lander` is the one command that starts Lander: it opens the board, and when telemetry does not run, the board starts telemetry in the background.
- `PROD-TELEMETRY-002` The first frame of the board does not wait for telemetry.
- `PROD-TELEMETRY-003` One telemetry process runs for each database file, so `lander` starts no second process when telemetry runs, and two boards that start at the same time give one process.
- `PROD-TELEMETRY-004` Telemetry that the board starts has no terminal, and it writes its output and its warnings to `~/.local/share/lander/telemetry.log`.
- `PROD-TELEMETRY-005` Before each poll, a log of more than 1,000,000 bytes keeps only its newer half.
- `PROD-TELEMETRY-006` Telemetry keeps running after `q` on the board, and after the Rex tab of the board closes.
- `PROD-TELEMETRY-007` `lander telemetry` runs telemetry in the foreground of the terminal.
- `PROD-TELEMETRY-008` `lander telemetry stop` stops the telemetry process, prints each delivery and resume that the stop waits for, waits until the process stops, and exits with 0 also when telemetry does not run.
- `PROD-TELEMETRY-009` `lander telemetry status` says whether telemetry runs, with its process ID, its build, and the path of the log, and whether that build is the build of the binary, and it exits with 0 when telemetry runs and with 1 when it does not run.
- `PROD-TELEMETRY-010` When telemetry stops while the board is open, the board starts it again one time.
- `PROD-TELEMETRY-011` When telemetry does not run and the board does not start it again, the header of the board shows one line with the reason and the path of the log, and the board still works.
- `PROD-TELEMETRY-012` When telemetry of another build runs, the board stops it cleanly one time and then starts telemetry of its own build, the header shows one line while this runs, and when the stop fails, the header shows one line with the command that restarts it.
- `PROD-TELEMETRY-013` A bad `config.toml` stops `lander` with its error, so the board does not open and starts no telemetry.
- `PROD-TELEMETRY-014` On SIGTERM and on SIGINT, telemetry starts no new poll, no new delivery, and no new resume, waits up to 30 seconds for each delivery and resume that runs, and then exits with 0, and a second signal or the end of the 30 seconds stops it at once with the exit code 1.
- `PROD-TELEMETRY-016` Before a command migrates the database, it stops telemetry of another build cleanly and waits until that telemetry stops, so telemetry of an older build never runs on a schema that it does not know, and when that telemetry gives no process ID, the command stops with an error and the database does not migrate.
- `PROD-TELEMETRY-017` A read of GitHub or Linear that fails in two polls of telemetry in a row keeps failing until a poll where it works, and telemetry tells the board and `lander doctor` each read that keeps failing, with its Tracker, its source, the error, and the time of its first failure, with no restart of telemetry.
- `PROD-TELEMETRY-018` A read that fails in one poll only, for example at one GitHub 502, tells the board and `lander doctor` nothing.
- `PROD-TELEMETRY-019` A rate limit of GitHub or Linear is a wait and not a read that fails, so it tells the board and `lander doctor` nothing.
