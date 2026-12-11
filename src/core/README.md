# core

The data model and the stage function. The stage of a payload is a pure function of the rows in SQLite. `work.ts` reads the planned work that the board shows.

`mission.ts` reads and writes the rows of each kind of mission, and finds an Issue by its key or its URL. `readMissions` gives each mission that runs: a mission with a payload that is not in a final stage, a plan mission that runs, and the review mission of the PR that the review queue shows. `project.ts` reads the Issues of a new Project mission, and the payloads that a merge makes ready. `plan.ts` finds the Issue or the Project that a plan mission plans. `review-queue.ts` gives the review queue and the reviews by hand that run from the rows of the open PRs, the review missions, and the rules of the config, and writes each skip.

`merge.ts` adds the merge gate of the Repo to a mergeable PR: the board shows the wait for the yes of the user, `m` writes the yes, and telemetry writes the fact that the PR is mergeable when the gate permits it.

`rungs.ts` writes the `rung` rows of each Repo of the config, and reads each payload whose merge commit waits for its next rung, with the settings of that rung. `qa.ts` writes the QA report of a mission for the merge commit that is live on a rung, with its evidence, and refuses a report while the payload waits for none on that rung. `promote.ts` adds the gate `promote_prod` to a merge commit that can go to prod: the board shows the wait for the yes of the user or for an approval of the promotion PR, and `y` writes the yes. It also writes the fact that a merge commit can go to its rung, and the mergeable fact of each promotion PR, when the gate permits it.

`text.d.ts` declares the files that Bun imports as text: `schema.sql`, and the writing skill of Lander in `skills/lander-writing/SKILL.md`.

`config` loads `~/.config/lander/config.toml` and the `.lander.toml` of each Repo into typed shapes. `docs/configuration.md` gives each key. Each kind module in `config/kinds` gives the keys of its kind and what the kind does: a live kind tells whether a commit is on the rung, a promote kind gives the promotion that the team prefers, and a qa kind gives the QA that the team prefers. `config/settings.ts` gives the keys of `config.toml` to the config menu and to the setup, and it writes a change only after the check of the loader. The setup writes all of its changes in one write. `config/skills.ts` lists the skills of the shared skill folders, `~/.agents/skills` and `.agents/skills` of each Repo, which belong to no harness.
