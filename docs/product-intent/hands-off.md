# Hands-off operation

- `PROD-HANDS-OFF-001` Lander starts each harness with the `command` of `config.toml` as the user wrote it, and it adds only what the harness contract needs, never a permission flag.
- `PROD-HANDS-OFF-002` Lander never reads or changes the configuration of a harness: its permissions, its trust list, its sign-in, or its settings.
- `PROD-HANDS-OFF-004` A gate is a stop that Lander adds, and each gate, `merge`, `promote_prod`, `start_project`, and `post_review`, is `ask` or `auto`.
- `PROD-HANDS-OFF-005` With no table in `config.toml`, the gates are `merge = "auto"`, `promote_prod = "ask"`, `start_project = "ask"`, and `post_review = "ask"`.
- `PROD-HANDS-OFF-006` For each gate of a Repo, the most specific table of `config.toml` that sets the gate wins: `[gates."<owner>/<repo>"]`, then `[gates."<owner>/*"]`, then `[gates]`.
- `PROD-HANDS-OFF-007` A gate table matches the owner and the name of a Repo in any case, as GitHub does.
- `PROD-HANDS-OFF-008` A gate set to `ask` in the `.lander.toml` of a Repo wins over each table of `config.toml`, and a gate set to `auto` in `.lander.toml` stops Lander with an error that names the file and the key.
- `PROD-HANDS-OFF-009` A manual agent is an agent that the user starts with a key on the board or with `lander start`, and no limit of auto agents blocks it or counts it.
- `PROD-HANDS-OFF-010` An Issue of a Repo of `config.toml` with the label of `auto_start_label` starts an auto agent when no Issue blocks it and fewer than `max_auto_agents` auto agents run.
- `PROD-HANDS-OFF-011` An Issue that waits for an auto slot shows the reason on the board, for example `waiting for an auto slot (3/3)`.
- `PROD-HANDS-OFF-012` With no value for `auto_start_label`, no agent starts by itself.
- `PROD-HANDS-OFF-013` If `auto_start_label` has a value and `max_auto_agents` has none, Lander does not start, and its one error names both keys.
- `PROD-HANDS-OFF-014` With `auto_resume = true`, the default, Lander resumes a lost agent one time by itself, and `auto_resume = false` turns this off.
- `PROD-HANDS-OFF-015` Each `agent` row records how the agent started, `manual` or `auto`, and only the `auto` agents count toward `max_auto_agents`.
- `PROD-HANDS-OFF-016` A manual start for an Issue with an open blocker, an open Issue with no merged PR, first asks a question that names each open blocker, and only `y` on the board or at the prompt of `lander start` starts the agent, while an Issue with no open blocker starts with no question.
