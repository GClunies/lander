# Hands-off operation

- `PROD-HANDS-OFF-001` Lander starts each harness with the `command` of `config.toml` as the user wrote it, and it adds only what the harness contract needs, never a permission flag.
- `PROD-HANDS-OFF-002` Lander never reads or changes the configuration of a harness: its permissions, its trust list, its sign-in, or its settings.
- `PROD-HANDS-OFF-004` A gate is a stop that Lander adds, and each gate, `merge`, `promote_prod`, `start_project`, `post_review`, `end_agent`, and `close_issue`, is `ask` or `auto`.
- `PROD-HANDS-OFF-005` With no table in `config.toml`, the gates are `merge = "ask"`, `promote_prod = "ask"`, `start_project = "ask"`, `post_review = "ask"`, `end_agent = "ask"`, and `close_issue = "ask"`.
- `PROD-HANDS-OFF-006` For each gate of a Repo, the most specific table of `config.toml` that sets the gate wins: `[gates."<owner>/<repo>"]`, then `[gates."<owner>/*"]`, then `[gates]`.
- `PROD-HANDS-OFF-007` A gate table matches the owner and the name of a Repo in any case, as GitHub does.
- `PROD-HANDS-OFF-008` A gate set to `ask` in the `.lander.toml` of a Repo wins over each table of `config.toml`, and a gate set to `auto` in `.lander.toml` stops Lander with an error that names the file and the key.
- `PROD-HANDS-OFF-014` With `auto_resume = true`, the default, Lander resumes a lost agent one time by itself while telemetry finds rex (`PROD-TELEMETRY-020`), and `auto_resume = false` turns this off.
- `PROD-HANDS-OFF-016` A manual start for an Issue with an open blocker, an open Issue with no merged PR, first asks a question that names each open blocker, and only `y` on the board or at the prompt of `lander start` starts the agent, while an Issue with no open blocker starts with no question.
- `PROD-HANDS-OFF-017` Lander starts an agent only when the user starts it, with a key on the board or with a command of the `lander` CLI, and telemetry starts no agent.
