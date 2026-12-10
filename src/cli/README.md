# cli

The composition root. `main.ts` is the entry point of the `lander` binary. It connects the other layers.

- `lander` opens the board.
- `lander telemetry` runs telemetry.
- `lander mission start <issue>` starts a mission for an Issue by its key or URL. `lander mission start --repo <repo> "<text>"` starts a mission for a request with no Issue. `lander mission start --project <project>` starts one mission for the open Issues of a Project, by its title or URL. When the gate `start_project` of the Repo is `"ask"`, it asks for a yes first.
- `lander mission plan <issue or project>` starts a plan mission for an Issue by its key or URL, or for a Project by its URL or title.
- `lander qa report <issue> <rung> pass|fail` writes the QA report for the merge commit of the payload of an Issue that is live on the rung. The evidence comes on stdin, one JSON object with the keys `command` and `output` on each line. `docs/configuration.md` gives the rules.
