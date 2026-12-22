# Doctor

- `PROD-DOCTOR-001` `lander doctor` checks that the program of the agent harness command is on the `PATH`, that `gh` is signed in to github.com, that the Rex server runs, that telemetry runs, that the `.lander.toml` of each Repo of `config.toml` exists and loads, and that the agent harness reads the shared skill folder of each skill of its table.
- `PROD-DOCTOR-002` `lander doctor` checks the sign-in of Linear only when a Repo uses Linear.
- `PROD-DOCTOR-003` Each fault is one line that names the fault and the command that repairs it, for example `gh auth login`.
- `PROD-DOCTOR-004` `lander doctor` exits with 0 when it finds no fault, and with 1 when it finds one.
- `PROD-DOCTOR-005` A bad `config.toml` is one fault, and the checks that need no config still run.
- `PROD-DOCTOR-006` `lander doctor` checks only that the program of a harness command is on the `PATH`, so it never runs a harness and never reads or changes the configuration of a harness.
- `PROD-DOCTOR-007` `lander doctor` changes no file and no row, so it opens no database, starts no Rex server, and refreshes no token of `gh`.
- `PROD-DOCTOR-008` Before an agent starts, Lander runs the same checks for the harness and the Repo of the agent, except the checks of the skills, of the statuses, of the reads that keep failing in telemetry, and of the rex of telemetry, and a fault shows on the board with its repair command and stops the start.
- `PROD-DOCTOR-009` When the agent harness reads a shared skill folder only through a folder of its own, which Lander does not read, `lander doctor` prints one note for each harness and shared folder, apart from the faults, with a command that shows that folder and the command that repairs it.
- `PROD-DOCTOR-010` A note does not change the exit code, so `lander doctor` exits with 0 when it finds notes and no fault.
- `PROD-DOCTOR-011` When telemetry does not run, `lander doctor` reports `Telemetry does not run.` with the repair `lander`.
- `PROD-DOCTOR-012` `lander doctor` reports each `status` of a rung that a Linear team of the Repo does not have, or that none of the open GitHub Projects linked to a GitHub repository of the Repo has, with the edit of `.lander.toml` as its repair, because Lander sets a status in each open GitHub Project of the Issue that has it, so a status needs only one of these Projects.
- `PROD-DOCTOR-013` `lander doctor` reads no status of a Tracker that is not signed in, so the sign-in is the one fault of that Tracker, and a read of the statuses that fails is a fault with the repair of the sign-in, `gh auth refresh --hostname github.com --scopes project` for GitHub or `linear auth login` for Linear.
- `PROD-DOCTOR-014` `lander doctor` reports each open GitHub Project linked to a GitHub repository of the Repo that has an option of a `status` of a rung and no option "Done", with the command that opens the Project as its repair.
- `PROD-DOCTOR-015` When telemetry runs, `lander doctor` reports each read of GitHub or Linear that keeps failing in telemetry as a fault that names its Tracker, its source, what it reads, and the error, with the repair of the sign-in of its Tracker as `PROD-DOCTOR-013` gives it, and the fault goes when the read works again.
- `PROD-DOCTOR-016` When telemetry runs and did not find rex, `lander doctor` reports `Telemetry cannot find rex, so it cannot start or resume agents.` with the repair `lander telemetry stop && lander`, because a telemetry that starts again looks for rex again.
- `PROD-DOCTOR-017` When a skill of the agent harness is `lander-writing` and no shared skill folder that the harness reads has it, `lander doctor` reports a fault with the command that installs it, `npx skills add GClunies/lander --skill lander-writing -g -a universal -y`.
