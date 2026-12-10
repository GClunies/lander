# Lander

Lander is a terminal program that plans and executes software work with agents. It follows each unit of work until it is live and checked in production.

Lander runs on macOS. It needs [Bun](https://bun.com) and Rex.

## Build and run

```sh
bun install
bun run build
./dist/lander
```

Press `?` to see each key. Press `q` to quit.

Lander reads `~/.config/lander/config.toml` when it starts. `docs/configuration.md` gives each key.

Lander keeps its state in `~/.local/share/lander/lander.db`. `docs/data-model.md` gives each table.

## Work on Lander

Read `AGENTS.md` first. It gives the rules and the commands to run before a PR. `GLOSSARY.md` defines the words of the product.
