# Guide

- `ARCH-GUIDE-001` `lander guide` in `src/cli/guide.ts` imports `GLOSSARY.md` and `docs/configuration.md` as text into the binary and takes the commands from `usageOf` of `src/cli/usage.ts`, so the guide holds no copy of the words, the keys, or the usage.
- `ARCH-GUIDE-002` `lander guide` runs before the config load and opens no database, and it loads `config.toml` only to give the next setup step of `nextStep`.
- `ARCH-GUIDE-003` `lander status` in `src/cli/status.ts` gives each line with `itemText` of `src/board/lines.ts`, from the lines of `itemsOf` and `reviewItems` of `src/board/tree.ts`, so the text of a line has one source.
- `ARCH-GUIDE-004` `lander status` reads the status of each agent that runs with `watchAgents` of `src/telemetry/agent.ts`, and the state line of telemetry with `telemetryLine` of `src/telemetry/process/socket.ts`, and it stops each watch after the first status of each agent or after 2 seconds.
- `ARCH-GUIDE-005` Lander calls no operation of the harness contract for the agent of the user, and only the harness of the user loads the Lander skill.
