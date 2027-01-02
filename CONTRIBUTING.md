# Contributing to Lander

Lander has one maintainer, who reviews issues and pull requests as time allows.

## Before you start

A small change can go straight to a pull request: a bug fix, a test, a documentation correction, or a focused improvement to existing behavior.

Open an issue first, and wait until the maintainer agrees to the approach, for any of these:

- A new feature or a new command.
- A new dependency.
- A change to a rule in `docs/product-intent/` or `docs/architecture-intent/`.
- A refactor that moves or renames modules.

Lander has strict design rules, so an agreement on the shape first keeps you from work that the review cannot accept. For a change to a rule, the maintainer agrees to the new rule first.

## Build from source

The build needs the [Bun](https://bun.com) version that `packageManager` in `package.json` pins. Run these commands in a checkout of this repository:

```sh
bun install --frozen-lockfile
bun run build
```

If you use [mise](https://mise.jdx.dev), put `mise exec --` before each `bun` command. It installs and runs the pinned version.

`bun run build` writes one binary, `dist/lander`. `dist/lander --version` prints `source`. Only the binary of a GitHub Release prints a version.

To run your build as `lander`, link it into a folder on your PATH:

```sh
mkdir -p ~/.local/bin
ln -sf "$PWD/dist/lander" ~/.local/bin/lander
```

The link stays correct after the next build.

## Open a pull request

`AGENTS.md` holds the rules for each pull request: the checks that it must pass, the form of its title, and the changes that the review rejects.
