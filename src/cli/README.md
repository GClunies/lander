# cli

The composition root. `main.ts` is the entry point of the `lander` binary. It connects the other layers.

- `lander` opens the board. The board starts telemetry in the background when telemetry does not run. `main.ts` imports `src/board/board.tsx` only for this command, so the other commands do not load OpenTUI.
- `lander --help` and `lander -h` print the usage of each command. `usage.ts` holds the forms of each command. An unknown command prints the usage and exits with 1.
- `lander status` in `status.ts` prints the board now from the database, so it needs no board that runs. Each line is the `itemText` of `src/board/lines.ts`, with the landed Issues too. A line whose mission runs names the status of the mission and the ID of its Rex tab. The command waits at most 2 seconds for the first status of each mission, and a mission with no status by then shows `mission no status yet`.
- `lander guide` in `guide.ts` prints the guide for an agent: what Lander is and how to work with it, then `GLOSSARY.md`, then the usage of each command from `usage.ts`, then the next setup step of `nextStep`. The binary holds `GLOSSARY.md` as text. The guide runs before the config load and opens no database, and a bad `config.toml` or `.lander.toml` makes its repair the next step. `lander guide config` prints `docs/configuration.md`, which the binary also holds as text.
- `lander telemetry` runs telemetry in the foreground. `lander telemetry status` and `lander telemetry stop` are in `telemetry.ts`.
- `lander mission start <issue>` starts a mission for an Issue by its key or URL. `lander mission start --repo <repo> "<text>"` starts a mission for a request with no Issue. `lander mission start --project <project>` starts one mission for the open Issues of a Project, by its title or URL. When the gate `start_project` of the Repo is `"ask"`, it asks for a yes first.
- `lander mission plan <issue or project>` starts a plan mission for an Issue by its key or URL, or for a Project by its URL or title.
- `lander review <PR>` starts the review of a PR by hand. The PR is a URL or `owner/name#number`. For a PR whose review mission runs, the tab of that mission gets the focus at once. When Rex shows that the tab is gone or that its program exited, the mission resumes in a new tab first.
- `lander qa report <issue> <rung> pass|fail` writes the QA report for the merge commit of the payload of an Issue that is live on the rung. The evidence comes on stdin, one JSON object with the keys `command` and `output` on each line. `docs/configuration.md` gives the rules.
