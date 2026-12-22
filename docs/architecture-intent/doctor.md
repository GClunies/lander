# Doctor

- `ARCH-DOCTOR-001` `src/telemetry/doctor.ts` holds the checks, and `agentFaults` gives the agent start the checks of `lander doctor` for one agent.
- `ARCH-DOCTOR-002` Lander knows that telemetry runs only when a process answers on `telemetry.sock`, the socket of the one-process rule.
- `ARCH-DOCTOR-003` The checks find each program with `Bun.which` and the `PATH` of Lander, and the doctor runs no program itself: the owning module of `gh`, `linear`, and `rex` runs the check of its program with that `PATH`.
- `ARCH-DOCTOR-004` The Linear check and telemetry know the sign-in of Linear in one way, `linearTokenCommand` (`linear auth token`), which only reads the API key, and the check does not print the key.
- `ARCH-DOCTOR-005` The check of the skills reads only `~/.agents/skills`, `.agents/skills` of each Repo, and the setup data of the adapter, gives a note and no fault for a folder that the harness reads only through a folder of its own, and `agentFaults` does not run it, because Lander cannot see a link in a folder of a harness.
- `ARCH-DOCTOR-006` The check of the statuses reads GitHub and Linear through `src/telemetry/tracker/statuses.ts` with the sign-ins of `gh` and `linear`, and `agentFaults` does not run it, because a status that the Tracker does not have stops no work of an agent.
- `ARCH-DOCTOR-007` The check of the reads that keep failing reads them from one connection to `telemetry.sock`, waits for them at most one second, so telemetry of an older build that writes none gives no fault, and `agentFaults` does not run it, because a read that keeps failing stops no work of an agent.
