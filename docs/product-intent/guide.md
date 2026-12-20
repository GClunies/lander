# Guide

- `PROD-GUIDE-001` The user works with Lander through any agent that can run the `lander` CLI, wherever it runs, because that CLI reads the board and drives Lander, and the board opens no pane for it.
- `PROD-GUIDE-002` The agent of the user connects to Lander through the Lander skill and the `lander` CLI, as it connects to Rex through the Rex skill.
- `PROD-GUIDE-003` `skills/lander/SKILL.md` tells the agent of the user to run `lander guide` and follow it, so the skill holds no guide that goes stale after an upgrade.
- `PROD-GUIDE-004` The user installs the Lander skill with `npx skills add GClunies/lander --skill lander -g -a universal -y` and the setup skill with `npx skills add GClunies/lander --skill lander-setup -g -a universal -y`, and Lander has no install code.
- `PROD-GUIDE-005` The guide tells the agent of the user to see the board with `lander status`, that each agent that Lander starts runs in its own Rex tab, that it uses the Rex skill for Rex, for example to read the screen of the tab of an agent, and that it may use the `lander` CLI in any way that it needs.
- `PROD-GUIDE-006` The guide tells the agent of the user to set up and tune Lander with the `lander-setup` skill, and gives the command that installs it.
- `PROD-GUIDE-007` The guide tells the agent of the user that only Lander starts the work of an Issue, a Project, or a request, from the board or with `lander start` or `lander plan`, in a new agent in its own Rex tab, so that `lander status` shows which agent works on which Issue and in which tab, and that an agent of the user that makes or edits an Issue does not plan the Issue or do its work in its own session, and runs `lander start` for it only when the user asks.
