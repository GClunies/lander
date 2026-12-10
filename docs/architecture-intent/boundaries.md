# Boundaries

- `ARCH-BOUNDARIES-001` Only code in `src/harness/<name>` imports the SDK or the files of the harness `<name>`.
- `ARCH-BOUNDARIES-002` The layers of `src`, from low to high, are `core`, `harness`, `telemetry`, `board`, and `cli`.
- `ARCH-BOUNDARIES-003` A layer never imports a higher layer.
