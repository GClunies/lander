# Configuration

- `ARCH-CONFIGURATION-001` Lander parses `config.toml` and each `.lander.toml` into typed shapes at start, and in the board and in telemetry when `followConfig` sees a new text of `config.toml` or of a `.lander.toml` that it names, and the code after the parse trusts those shapes.
- `ARCH-CONFIGURATION-002` One typed definition in `src/core/config` gives each key and its correct form to the loader and to each other reader of the keys.
- `ARCH-CONFIGURATION-003` A strategy kind is one module in `src/core/config/kinds` that names its part and its keys, and no other code lists the kinds.
- `ARCH-CONFIGURATION-004` Harness names are keys of data in the configuration, and no code outside an adapter branches on them.
