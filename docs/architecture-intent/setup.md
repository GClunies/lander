# Setup

- `ARCH-SETUP-001` `skills/lander-setup/SKILL.md` holds the one ordered list of questions, each with its key of `config.toml` and one sentence of help, and `src/board/setup` parses it one time.
- `ARCH-SETUP-002` The options and the check of each answer come from the typed definition in `src/core/config` and from the setup data of each adapter, and a key with fixed values needs no code in the setup.
- `ARCH-SETUP-003` Each adapter registration holds its setup data as types: the options of its mission command and its chat command, each with its flag and its values, and how its harness reads each shared skill folder: by itself, only through a folder of its own, or not at all.
- `ARCH-SETUP-004` The setup gets its facts only from `SetupSources` of `src/telemetry/setup.ts`: `~/.agents/skills`, `.agents/skills` of each Repo, the git remotes of a folder, the labels of GitHub, the teams of Linear, and the checks of `lander doctor`.
- `ARCH-SETUP-005` The setup calls no operation of the harness contract, and it writes `config.toml` only with `changeSettings` of `src/core/config/settings.ts`, one time, after the check of the loader.
- `ARCH-SETUP-006` After the write, the board loads `config.toml` again into the config of its control, so each later read of the board uses the new values.
