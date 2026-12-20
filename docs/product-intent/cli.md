# CLI

- `PROD-CLI-001` `lander --help` and `lander -h` print the usage of each command and exit with 0, and they open no board.
- `PROD-CLI-002` An unknown command prints the usage of each command and exits with 1.
- `PROD-CLI-003` `lander review <PR>` starts a review by hand with a URL of a PR or `owner/name#number`, and it exits with 1 and prints the reason for a refused PR.
- `PROD-CLI-004` `lander review <PR>` for a PR whose review agent runs goes to the tab of that agent at once, and when the tab is gone or its program exited, it resumes the agent in a new tab first.
- `PROD-CLI-005` `lander --help` lists `lander status`, `lander guide`, and `lander guide config` with the other commands.
- `PROD-CLI-006` `lander status` prints the board now from the database, so it works while no board runs: one line for each line of the review queue, each review by hand, and each Repo of `config.toml` with its Projects, Issues, and requests, the done ones too.
- `PROD-CLI-007` Each line of `lander status` is the text of the line of the board from one function, with its stage and its whole reason, and a line whose agent runs names the status of the agent and the ID of its Rex tab, for example `    #14 Export · working · no PR yet · agent ● working · tab <ID>`.
- `PROD-CLI-008` `lander status` waits at most 2 seconds for the first status of each agent that runs, and an agent whose harness gives no status in that wait shows `agent no status yet`.
- `PROD-CLI-009` With no line, `lander status` prints `No Repos yet.`, and it takes no argument.
- `PROD-CLI-010` `lander guide` prints the guide for an agent: what Lander is and how to work with it, then the words of `GLOSSARY.md` with no "Words to avoid" table, then `## Commands` with the usage of each command, then `## Setup` with the next setup step, each from its one source in the binary, so the guide matches the installed version.
- `PROD-CLI-011` `lander guide` needs no database and no board, and a `config.toml` or a `.lander.toml` that fails to load makes `Repair the config first: <error>` its setup step, where the error names the file.
- `PROD-CLI-012` `lander guide config` prints `docs/configuration.md`, which the binary holds as text.
- `PROD-CLI-013` `lander start`, `lander qa report`, and `lander issue edit` find an Issue or a Project by its key, URL, or title only in the Repos of `config.toml`, so an Issue of a Repo that left `config.toml` makes no reference name two Issues or two Projects.
- `PROD-CLI-014` `lander issue edit <issue> <change>...` makes one write for each change flag, all of them or none, where a flag that adds or removes can repeat, and `lander --help` gives each flag with the Tracker that it is for when only one Tracker takes it.
- `PROD-CLI-015` `lander issue new --repo <repo> --title <title>` makes the write of the create of an Issue in the GitHub repository or the Linear team of the Repo, which `--source` names when the Repo has more than one, with the fields of its other change flags, it takes no `--state`, no blocker, and no remove, and in a Repo that telemetry has not read yet it waits for the first poll of the Repo before it makes the write.
- `PROD-CLI-016` `lander issue edit` and `lander issue new` start telemetry when it does not run, as the board does, wait until each of their writes settles, print one line for each write with its outcome and its reason, and exit with 0 when each write is done, and with 1 when one is skipped or failed or when telemetry cannot run, which leaves the writes pending.
- `PROD-CLI-017` `lander issue edit` and `lander issue new` exit with 1 and print the reason for a wrong flag, a field that the Tracker does not have, a value that is not an option of the Tracker, and a change that changes nothing, and they make no write then.
