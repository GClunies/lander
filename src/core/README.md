# core

The data model and the stage function. The stage of a payload is a pure function of the rows in SQLite. `work.ts` reads the planned work that the board shows.

`mission.ts` reads and writes the rows of each kind of mission, and finds an Issue by its key or its URL. `readMissions` gives each mission that runs: a mission with a payload that is not in a final stage, a plan mission that runs, and the review mission of the PR that the review queue shows. `project.ts` reads the Issues of a new Project mission, and the payloads that a merge makes ready. `plan.ts` finds the Issue or the Project that a plan mission plans. `review-queue.ts` gives the review queue from the rows of the PRs of other people and the rules of the config, and writes each skip.

`merge.ts` adds the merge gate of the Repo to a ready PR: the board shows the wait for the yes of the user, `m` writes the yes, and telemetry writes the fact that the PR is ready to merge when the gate permits it.

`text.d.ts` declares the files that Bun imports as text: `schema.sql`, and the writing skill of Lander in `skills/lander-writing/SKILL.md`.

`config` loads `~/.config/lander/config.toml` and the `.lander.toml` of each Repo into typed shapes. `docs/configuration.md` gives each key. `config/settings.ts` gives the keys of `config.toml` to the config menu, and it writes a change only after the check of the loader.
