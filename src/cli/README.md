# cli

The composition root. `main.ts` is the entry point of the `lander` binary. It connects the other layers.

- `lander` opens the board.
- `lander telemetry` runs telemetry.
- `lander mission start <issue>` starts a mission for an Issue by its key or URL. `lander mission start --repo <repo> "<text>"` starts a mission for a request with no Issue.
- `lander mission plan <issue or project>` starts a plan mission for an Issue by its key or URL, or for a Project by its URL or title.
