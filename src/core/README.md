# core

The data model and the stage function. The stage of a payload is a pure function of the rows in SQLite. `work.ts` reads the planned work that the board shows.

`config` loads `~/.config/lander/config.toml` and the `.lander.toml` of each Repo into typed shapes. `docs/configuration.md` gives each key.
