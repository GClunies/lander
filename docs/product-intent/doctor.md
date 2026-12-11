# Doctor

- `PROD-DOCTOR-001` `lander doctor` checks that the program of the mission harness command and of the chat command is on the `PATH`, that `gh` is signed in to github.com, that the Rex server runs, that telemetry runs, that the `.lander.toml` of each Repo of `config.toml` exists and loads, and that the mission harness reads the shared skill folder of each skill of its table.
- `PROD-DOCTOR-002` `lander doctor` checks the sign-in of Linear only when a Repo uses Linear.
- `PROD-DOCTOR-003` Each fault is one line that names the fault and the command that repairs it, for example `gh auth login`.
- `PROD-DOCTOR-004` `lander doctor` exits with 0 when it finds no fault, and with 1 when it finds one.
- `PROD-DOCTOR-005` A bad `config.toml` is one fault, and the checks that need no config still run.
- `PROD-DOCTOR-006` `lander doctor` checks only that the program of a harness command is on the `PATH`, so it never runs a harness and never reads or changes the configuration of a harness.
- `PROD-DOCTOR-007` `lander doctor` changes no file and no row, so it opens no database, starts no Rex server, and refreshes no token of `gh`.
- `PROD-DOCTOR-008` Before a mission starts, Lander runs the same checks for the harness and the Repo of the mission, except the check of the skills, and a fault shows on the board with its repair command and stops the start.
- `PROD-DOCTOR-009` When the mission harness reads a shared skill folder only through a folder of its own, which Lander does not read, `lander doctor` prints one note for each harness and shared folder, apart from the faults, with a command that shows that folder and the command that repairs it.
- `PROD-DOCTOR-010` A note does not change the exit code, so `lander doctor` exits with 0 when it finds notes and no fault.
- `PROD-DOCTOR-011` When telemetry does not run, `lander doctor` reports `Telemetry does not run.` with the repair `lander`.
