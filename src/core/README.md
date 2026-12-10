# core

The data model and the stage function. The stage of a payload is a pure function of the rows in SQLite. `work.ts` reads the planned work that the board shows.

`mission.ts` reads and writes the rows of each mission. `project.ts` reads the Issues of a new Project mission, and the payloads that a merge makes ready. `plan.ts` reads the plan missions that run, and finds the Issue or the Project that a plan mission plans. `review-queue.ts` gives the review queue from the rows of the PRs of other people and the rules of the config, and writes each skip and each review mission.

`config` loads `~/.config/lander/config.toml` and the `.lander.toml` of each Repo into typed shapes. `docs/configuration.md` gives each key. `config/settings.ts` gives the keys of `config.toml` to the config menu, and it writes a change only after the check of the loader.
