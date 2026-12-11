# Telemetry

- `PROD-TELEMETRY-001` `lander` is the one command that starts Lander: it opens the board, and when telemetry does not run, the board starts telemetry in the background.
- `PROD-TELEMETRY-002` The first frame of the board does not wait for telemetry.
- `PROD-TELEMETRY-003` One telemetry process runs for each database file, so `lander` starts no second process when telemetry runs, and two boards that start at the same time give one process.
- `PROD-TELEMETRY-004` Telemetry that the board starts has no terminal, and it writes its output and its warnings to `~/.local/share/lander/telemetry.log`.
- `PROD-TELEMETRY-005` Before each poll, a log of more than 1,000,000 bytes keeps only its newer half.
- `PROD-TELEMETRY-006` Telemetry keeps running after `q` on the board, and after the Rex tab of the board closes.
- `PROD-TELEMETRY-007` `lander telemetry` runs telemetry in the foreground of the terminal.
- `PROD-TELEMETRY-008` `lander telemetry stop` stops the telemetry process, waits until it stops, and exits with 0 also when telemetry does not run.
- `PROD-TELEMETRY-009` `lander telemetry status` says whether telemetry runs, with its process ID, its build, and the path of the log, and whether that build is the build of the binary, and it exits with 0 when telemetry runs and with 1 when it does not run.
- `PROD-TELEMETRY-010` When telemetry stops while the board is open, the board starts it again one time.
- `PROD-TELEMETRY-011` When telemetry does not run and the board does not start it again, the header of the board shows one line with the reason and the path of the log, and the board still works.
- `PROD-TELEMETRY-012` When telemetry of another build runs, the header of the board shows one line with the command that restarts it, and after `lander telemetry stop` the board starts telemetry of its own build.
- `PROD-TELEMETRY-013` A bad `config.toml` stops `lander` with its error, so the board does not open and starts no telemetry.
