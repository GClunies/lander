---
name: lander-setup
description: Set up or tune Lander for the user, in three stages. Use when the user asks to set up Lander, to tune Lander, or to add a Repo, rungs, QA, gates, or the review queue to Lander.
---

# The setup of Lander

You set up Lander for the user in three stages. Each stage ends with a working config and offers the next stage. The user can stop after any stage and come back later: "Ask your agent to tune Lander" starts the next stage.

Before you start, run `lander guide` for the words of Lander and the next setup step, and `lander guide config` for the reference of each key of `~/.config/lander/config.toml` and of `.lander.toml`. Take each key, its form, and its default from the reference.

Rules for each stage:

- Ask one question at a time. Give your recommended answer first, from what you can see on this machine, for example the harnesses on the PATH, the Git remotes of a folder, and the skills in `~/.agents/skills`.
- Edit `config.toml` and keep its comments and its order. Write only the keys that the user chose. A key at its default stays out.
- After each change, run `lander doctor`, and fix each fault with the user before you go on.
- The board and telemetry read `config.toml` and the `.lander.toml` of each Repo again by themselves, so they need no restart.
- When the user comes back after stage 1, ask whether the automations of stage 2 are on in the tracker of each Repo, or which stage the user wants. The config does not show stage 2, so the next setup step of `lander guide` cannot tell it. Start at stage 2 or at stage 3 by the answer.

## Stage 1: start

Ask only what a new user needs to start, as fast as you can:

1. The harness of the agents that Lander starts: `agent.harness`, and its command in `harness.<harness>.command` only when the user wants flags, for example a model.
2. One Repo: the folder of the Repo, and its tracker: the GitHub repositories or the Linear teams whose Issues belong to the Repo. Add it to `[[repos]]`.
3. If the folder has no `.lander.toml`, write one with `rungs = []`, so the Repo starts with no rungs.

Write `config.toml`, run `lander doctor`, and tell the user to run `lander` in a Rex tab to see the board.

Then offer stage 2: "Your Linear or GitHub Project can move each Issue as its work moves. Shall we set that up now? You can also come back later: ask your agent to tune Lander."

## Stage 2: let the team see work move

Lander moves an Issue or request only on a signal from GitHub or Linear, and the team sees the work move in its tracker. Help the user set the automations of the tracker of each Repo:

- GitHub Issues: to keep linked Issues open until QA passes, ask the user to clear **Auto-close issues with merged linked pull requests** under **Settings > General > Issues** in each repository. Check the setting with the user. `Closes #<n>` still links the PR to the Issue.
- GitHub Projects: the built-in workflows that set the status of an item when its Issue or PR opens, closes, or merges. See https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-built-in-automations.
- Linear: the GitHub integration, which links each PR to its Issue and moves the status of the Issue as the PR moves. Choose an open status for a merged PR to keep the Issue open through QA. See https://linear.app/docs/github and https://linear.app/docs/configuring-workflows.

These automations live in the tracker, not in `config.toml`. Walk the user through the screens, and check each choice with them.

Then offer stage 3: "Lander can follow each deploy, check QA, auto-merge the PRs of the Repos that you choose, and queue the PRs that ask for your review. Shall we set that up now? You can also come back later: ask your agent to tune Lander."

## Stage 3: tune

Go through these parts in order, and let the user skip any part. When the next setup step of `lander guide` names one of the parts, offer that part first.

1. Rungs: the `[[rungs]]` of the `.lander.toml` of each Repo: how Lander sees that a merge commit is live on each rung, and how the commit goes to the next rung.
2. QA: the `qa` part of each rung, or `harness.<harness>.qa_skill` for each rung with no `qa` part.
3. Skills: the work, review, and writing skills of the harness.
4. Gates: `[gates]`, and a table of gates for a pattern of GitHub repositories when the user wants other gates for work and for personal repositories. Tell the user where each gate with `ask` waits for the yes, from the reference: for `merge`, `post_review`, and `end_agent`, the agent asks the user in its tab, not the board. With `end_agent = "auto"`, an agent ends by itself after its closing report, and Lander removes its worktree and its branch. With `close_issue = "ask"`, the user confirms `Close the Issue` under `Lifecycle` in the detail pane on the board, even after the agent ends. With `close_issue = "auto"`, Lander closes an open Issue once when it is done, with or without QA rungs.
5. Notifications: `[notifications]`.
6. The review queue: `[review_queue]` and its rules.
7. The theme of the board: `theme`, `"lander"` for the built-in colors or `"system"` for the colors of the terminal theme. Write it above the first table of the file.

After the last part, run `lander doctor`. Tell the user that `lander guide` and the help screen of the board name the next setup step while the config does not have it, and that they can come back at any time: ask your agent to tune Lander.
