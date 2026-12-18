# Data model

- `ARCH-DATA-MODEL-001` SQLite is the one source of state, and `src/core/schema.sql` is the one definition of its tables.
- `ARCH-DATA-MODEL-002` Each table is `STRICT`, and each column that holds the ID of another row is a foreign key.
- `ARCH-DATA-MODEL-003` No column stores a stage, or a status that other rows can give.
- `ARCH-DATA-MODEL-004` A `signal` row has a unique `source_id`, and a second write of the same signal changes nothing.
- `ARCH-DATA-MODEL-005` A change to the schema is a new migration that raises `PRAGMA user_version`.
- `ARCH-DATA-MODEL-006` The stage of an Issue or request comes only from the pure function `stage` in `src/core/stage.ts`, which reads its `work` row and the rows that belong to it.
- `ARCH-DATA-MODEL-007` The function `stage` gives a stage and a reason for each set of rows, and the same rows give the same stage.
- `ARCH-DATA-MODEL-008` An Issue or request is landed only if QA passed on the last rung of its Repo, for the commit that is live there.
- `ARCH-DATA-MODEL-009` The newest change PR or fix PR of an Issue or request decides its stage, so a new fix PR moves it back before the first rung.
- `ARCH-DATA-MODEL-010` The rungs of a Repo climb in the order dev, staging, prod.
- `ARCH-DATA-MODEL-011` Each transaction that writes starts with `BEGIN IMMEDIATE`, so it waits up to the busy timeout for the write lock of another process, for example during the claim of `telemetry.sock`.
- `ARCH-DATA-MODEL-012` The `delivery` row of a signal and an agent gives the three states of the delivery, no row when telemetry did not send the fact, `finished = 0` when the send started and did not finish, and `finished = 1` when the harness has the fact, so telemetry writes the row before `deliver` and finishes it after `deliver` returns.
- `ARCH-DATA-MODEL-013` An auto agent with a `block` and no `session` when telemetry starts is a start that a stop interrupted, because only telemetry starts an auto agent and writes its session, and one telemetry process runs.
- `ARCH-DATA-MODEL-014` `connectDatabase` in `src/core/database.ts` opens each connection to the database, also in a test, so each one has the busy timeout, and `bun run lint` makes sure of this.
- `ARCH-DATA-MODEL-015` The rows of a Repo that leaves the config stay, and each reader of open work in `src/core`, the board, `lander status`, the queue of auto agents, the Issues of a Project start, and each lookup of an Issue or a Project by its key, URL, or title, reads only the Repos of the config by their names.
- `ARCH-DATA-MODEL-016` The work of the board keeps each agent of an Issue that the work shows, also when the Repo of the agent left the config, so the board watches the agent of each Issue row.
