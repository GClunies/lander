# Setup

- `PROD-SETUP-001` The agent of the user runs the guided setup with `skills/lander-setup/SKILL.md`, and the board has no setup screen.
- `PROD-SETUP-002` The setup asks one question at a time, with its recommended answer first, from what the agent sees on the machine, for example the harnesses on the `PATH`, the Git remotes of a folder, and the skills of `~/.agents/skills`.
- `PROD-SETUP-003` The setup runs in three stages, and each stage ends with a working config and offers the next stage.
- `PROD-SETUP-004` Stage 1 asks only what a new user needs to start: the mission harness and its command, one Repo and its GitHub repositories or Linear teams, and a `.lander.toml` with `rungs = []` when the folder has none.
- `PROD-SETUP-023` After each change, the board and telemetry use the new values with no restart, and the agent runs `lander doctor` and fixes each fault with the user before it goes on.
- `PROD-SETUP-024` When `config.toml` does not exist, the empty list of the board shows `No Repos yet.` and on the next line `New here? Ask your agent to set up Lander.`.
- `PROD-SETUP-026` Stage 2 helps the user turn on the automations of GitHub Projects or of Linear that let the team see work move, which live in the tracker and not in `config.toml`.
- `PROD-SETUP-027` Stage 3 tunes the rungs, the QA, the skills, the gates, the notifications, the auto missions, the review queue, and the theme of the board, and the user can skip each part.
- `PROD-SETUP-028` The user can stop after any stage, and each stage says how to come back to the next one: ask the agent to tune Lander.
- `PROD-SETUP-029` One function gives the next setup step from `config.toml` and the `.lander.toml` of each Repo, in the order of the stages: the first Repo and a QA skill for a rung with no QA method, and a choice that the config states as final, such as `rungs = []` for a Repo with no deploy target, no label of auto missions, or a review queue with no rules, is no step.
- `PROD-SETUP-030` `lander guide` and the help screen of the board show the next setup step as `Next: <step>. <ask>`, where the ask of the first Repo is `Ask your agent to set up Lander.` and the ask of each other step is `Ask your agent to tune Lander.`.
- `PROD-SETUP-031` A step goes away when the config has it, so Lander stores no step, and no flag dismisses it.
- `PROD-SETUP-032` When the user comes back after stage 1, the agent asks whether the automations of stage 2 are on, and starts at stage 2 or at stage 3 by the answer, because the config cannot show stage 2, and in stage 3 it offers the part of the next setup step first.
- `PROD-SETUP-033` The setup keeps the comments and the order of the keys of `config.toml`, and it writes only the keys that the user chose, so a key at its default stays out.
