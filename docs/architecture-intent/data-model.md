# Data model

- `ARCH-DATA-MODEL-001` SQLite is the one source of state, and `src/core/schema.sql` is the one definition of its tables.
- `ARCH-DATA-MODEL-002` Each table is `STRICT`, and each column that holds the ID of another row is a foreign key.
- `ARCH-DATA-MODEL-003` No column stores a stage, or a status that other rows can give.
- `ARCH-DATA-MODEL-004` A `signal` row has a unique `source_id`, and a second write of the same signal changes nothing.
- `ARCH-DATA-MODEL-005` A change to the schema needs the approval of the user, and it is a new migration that raises `PRAGMA user_version`.
- `ARCH-DATA-MODEL-006` The stage of a payload comes only from the pure function `stage` in `src/core/stage.ts`, which reads the rows of the payload.
- `ARCH-DATA-MODEL-007` The function `stage` gives a stage and a reason for each set of rows, and the same rows give the same stage.
- `ARCH-DATA-MODEL-008` A payload is landed only if QA passed on the last rung of its Repo, for the commit that is live there.
- `ARCH-DATA-MODEL-009` The newest change PR or fix PR of a payload decides its stage, so a new fix PR moves the payload back before the first rung.
- `ARCH-DATA-MODEL-010` The rungs of a Repo climb in the order dev, staging, prod.
- `ARCH-DATA-MODEL-011` Each transaction that writes starts with `BEGIN IMMEDIATE`, so it waits up to the busy timeout for the write lock of another process, for example during the claim of `telemetry.sock`.
