# Setup

- `ARCH-SETUP-001` `skills/lander-setup/SKILL.md` holds the one setup of Lander as stages for an agent, and no code of Lander parses it.
- `ARCH-SETUP-002` The setup skill takes each key, its form, and its default from `lander guide config`, and the next setup step from `lander guide`, so it holds no copy of the reference of the keys.
- `ARCH-SETUP-003` Each adapter registration holds its setup data `HarnessSetup` of `src/harness/setup.ts` as types: how its harness reads each shared skill folder, by itself, only through a folder of its own, or not at all, which `lander doctor` checks.
- `ARCH-SETUP-006` The board reads `config.toml` and the `.lander.toml` of each Repo again with `followConfig` of `src/core/config/load.ts` on its 15 second tick, puts a new config into its control, keeps the config before it for a text that fails the check of the loader, and reads the files again on the next tick after a read that fails.
- `ARCH-SETUP-007` `nextStep` in `src/core/config/next-step.ts` is the one source of the next setup step, a pure function of the config that stores nothing, and `lander guide` and the help screen of the board call it.
