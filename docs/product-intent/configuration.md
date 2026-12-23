# Configuration

- `PROD-CONFIGURATION-001` `~/.config/lander/config.toml` holds the choices of the user, and Lander starts with the defaults when the file does not exist.
- `PROD-CONFIGURATION-002` Each Repo has a `.lander.toml` that declares its rungs and the gates that it sets to `ask`, and `rungs = []` declares a Repo with no deploy target.
- `PROD-CONFIGURATION-003` A bad file stops Lander at start with one error that names the file, the key, and the correct form.
- `PROD-CONFIGURATION-004` A skill key with no value gives the built-in behavior of the harness, except `writing_skill`, whose value is then `lander-writing`, the writing skill of Lander.
- `PROD-CONFIGURATION-005` A rung with no `qa` part gets the `skill` kind with no skill, so the first prompt states the QA skill of the harness for the rung, or no method when the config names no QA skill.
- `PROD-CONFIGURATION-006` Telemetry reads `config.toml` and the `.lander.toml` of each Repo again before each poll when one of their texts changed, so a change, for example a new Repo or a new rung, needs no restart, and a text that fails the check keeps the config before it with a warning.
