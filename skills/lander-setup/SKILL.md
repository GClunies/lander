---
name: lander-setup
description: The guided setup of Lander. The user types /lander-setup in the chat box of the board, and Lander asks these questions in this order. Lander runs the setup by itself and calls no harness.
---

# The setup of Lander

Lander asks one question at a time in the chat box, and writes `~/.config/lander/config.toml` one time, after a yes. Each item below is one question: the key of `config.toml` that the answer sets, and the help that the question shows. `<harness>` is the harness of `mission.harness`. Lander asks each `repos` question for each Repo.

The options of each question come from the typed definition of the key in `src/core/config`, and from the data of each adapter in `src/harness`.

## Questions

- `mission.harness`: The harness that runs each mission in its Rex tab.
- `harness.<harness>.command`: The command that starts the harness of a mission, and Lander adds only the first prompt to it.
- `chat.harness`: The harness that answers the questions of the chat box.
- `chat.command`: The command that answers the chat, so give it only the permissions that read.
- `chat.height_percent`: The height of the chat box when the board opens, as a percent of the board height.
- `harness.<harness>.plan_skill`: The skill of a plan mission.
- `harness.<harness>.work_skill`: The skill of a mission that executes a payload.
- `harness.<harness>.qa_skill`: The QA skill that the first prompt gives for a rung with no `qa` part.
- `harness.<harness>.review_skill`: The skill of a review mission.
- `harness.<harness>.writing_skill`: The skill for each text that a mission writes in your name.
- `repos.path`: The folder of the Repo, which must have a `.lander.toml`.
- `repos.github`: The GitHub repositories whose Issues belong to the Repo.
- `repos.linear`: The Linear teams whose Issues belong to the Repo.
- `gates.merge`: With "ask", Lander waits for your yes before a merge.
- `gates.promote_prod`: With "ask", Lander waits for your yes before a promotion to prod.
- `gates.start_project`: With "ask", Lander waits for your yes before it starts a mission for a Project.
- `gates.post_review`: With "ask", Lander waits for your yes before it posts a review.
- `notifications.channel`: Where Lander sends a notification when a mission stops.
- `notifications.quiet_time`: The time of day when Lander sends no notification.
- `mission.auto_resume`: With true, Lander resumes a lost mission one time by itself.
- `mission.auto_start_label`: The label that starts an auto mission for an Issue.
- `mission.max_auto_missions`: The most auto missions that run at one time.
- `review_queue.enabled`: With false, the board shows no review queue.
- `review_queue.only_matching`: With true, the review queue keeps out each PR that matches no rule.
- `review_queue.rules`: The rules of the review queue, in order, as a TOML list.
