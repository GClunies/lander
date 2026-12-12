# Agent

- `PROD-AGENT-001` The user works with Lander through any harness in a Rex pane next to the board, which the user splits and starts with Rex, and the board opens no pane.
- `PROD-AGENT-002` The agent connects to Lander through the Lander skill and the `lander` CLI, as it connects to Rex through the Rex skill.
- `PROD-AGENT-003` `skills/lander/SKILL.md` tells the agent to run `lander guide` and follow it, so the skill holds no guide that goes stale after an upgrade.
- `PROD-AGENT-004` The user installs the Lander skill with `npx skills add GClunies/lander --skill lander -g -a universal -y` and the setup skill with `npx skills add GClunies/lander --skill lander-setup -g -a universal -y`, and Lander has no install code.
- `PROD-AGENT-005` The guide tells the agent to see the board with `lander status`, that each mission runs in its own Rex tab, that it uses the Rex skill for Rex, for example to read the screen of the tab of a mission, and that it may use the `lander` CLI in any way that it needs.
- `PROD-AGENT-006` The guide tells the agent to set up and tune Lander with the `lander-setup` skill, and gives the command that installs it.
