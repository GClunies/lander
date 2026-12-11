# Boundaries

- `ARCH-BOUNDARIES-001` Only code in `src/harness/<name>` imports the SDK or the files of the harness `<name>`.
- `ARCH-BOUNDARIES-002` The layers of `src`, from low to high, are `core`, `harness`, `telemetry`, `board`, and `cli`.
- `ARCH-BOUNDARIES-003` A layer never imports a higher layer.
- `ARCH-BOUNDARIES-004` No code in `src` names a configuration folder of a harness, or the environment variable that moves one, for example `~/.claude`, `.flywheel`, or `CODEX_HOME`, except the `check` and the `repair` commands of a shared skill folder in the adapter of that harness, which Lander shows and never runs.
