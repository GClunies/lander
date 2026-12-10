# Data model

- `ARCH-DATA-MODEL-001` SQLite is the one source of state, and `src/core/schema.sql` is the one definition of its tables.
- `ARCH-DATA-MODEL-002` Each table is `STRICT`, and each column that holds the ID of another row is a foreign key.
- `ARCH-DATA-MODEL-003` No column stores a stage, or a status that other rows can give.
- `ARCH-DATA-MODEL-004` A `signal` row has a unique `source_id`, and a second write of the same signal changes nothing.
- `ARCH-DATA-MODEL-005` A change to the schema needs the approval of the user, and it is a new migration that raises `PRAGMA user_version`.
