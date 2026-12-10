# Hands-off operation

- `PROD-HANDS-OFF-001` Lander starts each harness with the `command` of `config.toml` as the user wrote it, and it adds only what the harness contract needs, never a permission flag.
- `PROD-HANDS-OFF-002` Lander never reads or changes the configuration of a harness: its permissions, its trust list, its sign-in, or its settings.
- `PROD-HANDS-OFF-003` The chat has its own `command`, and with no `chat.command` the chat uses the program of its harness with no flag.
- `PROD-HANDS-OFF-004` A gate is a stop that Lander adds, and each gate, `merge`, `promote_prod`, `start_project`, and `post_review`, is `ask` or `auto`.
- `PROD-HANDS-OFF-005` With no table in `config.toml`, the gates are `merge = "auto"`, `promote_prod = "ask"`, `start_project = "ask"`, and `post_review = "ask"`.
- `PROD-HANDS-OFF-006` For each gate of a Repo, the most specific table of `config.toml` that sets the gate wins: `[gates."<owner>/<repo>"]`, then `[gates."<owner>/*"]`, then `[gates]`.
- `PROD-HANDS-OFF-007` A gate table matches the owner and the name of a Repo in any case, as GitHub does.
- `PROD-HANDS-OFF-008` A gate set to `ask` in the `.lander.toml` of a Repo wins over each table of `config.toml`, and a gate set to `auto` in `.lander.toml` stops Lander with an error that names the file and the key.
- `PROD-HANDS-OFF-009` A manual mission is a mission that the user starts with a key on the board or with `lander mission start`, and Lander always starts it, with no limit that blocks it or counts it.
- `PROD-HANDS-OFF-010` An Issue with the label of `auto_start_label` starts an auto mission when no Issue blocks it and fewer than `max_auto_missions` auto missions run.
- `PROD-HANDS-OFF-011` An Issue that waits for an auto slot shows the reason on the board, for example `waiting for an auto slot (3/3)`.
- `PROD-HANDS-OFF-012` With no value for `auto_start_label`, no mission starts by itself.
- `PROD-HANDS-OFF-013` If `auto_start_label` has a value and `max_auto_missions` has none, Lander does not start, and its one error names both keys.
- `PROD-HANDS-OFF-014` With `auto_resume = true`, the default, Lander resumes a lost mission one time by itself, and `auto_resume = false` turns this off.
- `PROD-HANDS-OFF-015` Each `mission` row records how the mission started, `manual` or `auto`, and only the `auto` missions count toward `max_auto_missions`.
