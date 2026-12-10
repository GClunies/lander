# Review queue

- `PROD-REVIEW-QUEUE-001` The review queue holds each open PR of a GitHub repository of the config that asks the signed-in user for a review, and each one that matches a rule of `review_queue.rules` and that the user did not review.
- `PROD-REVIEW-QUEUE-002` The queue leaves out each PR that the signed-in user opened, by the GitHub login of its author, and each PR that has a `pull_request` row of a mission.
- `PROD-REVIEW-QUEUE-003` The first rule that matches a PR gives its place in the queue, a PR that matches no rule goes after each PR that matches one, and in one rule the oldest PR goes first.
- `PROD-REVIEW-QUEUE-004` With `only_matching = true`, a PR that matches no rule stays out of the queue, also when it asks the user for a review.
- `PROD-REVIEW-QUEUE-005` The board shows the queue as one line above the Repos, with the count of its PRs and one PR with its author, and it shows no line for an empty queue.
- `PROD-REVIEW-QUEUE-006` `shift+enter` on the line starts a review mission for its PR in a new session in a new Rex tab, and then closes the tab of the review before it, so each review starts with a fresh context.
- `PROD-REVIEW-QUEUE-007` A review mission loads the `review_skill` of the harness when the config names one, and its first prompt names the `writing_skill` that the user prefers for the draft review, or gives the writing skill of Lander when the config names none.
- `PROD-REVIEW-QUEUE-008` With `post_review = "ask"`, the first prompt tells the mission to post nothing to GitHub before the yes and to show the draft in its tab, where the user can ask for changes.
- `PROD-REVIEW-QUEUE-009` `y` on the line gives the yes of the user to the review mission as a fact while the mission works or is idle, and with `post_review = "auto"` the first prompt tells the mission to post the review when the draft is done.
- `PROD-REVIEW-QUEUE-010` The PR of a review mission stays on the line until the user finishes it, that is, until GitHub has a review of the user and asks for no new one, or until the user skips it.
- `PROD-REVIEW-QUEUE-011` `s` skips the PR on the line, so it goes to the end of the queue and the next PR loads.
- `PROD-REVIEW-QUEUE-012` With `enabled = false`, telemetry reads no PR for review, and the board shows no queue.
- `PROD-REVIEW-QUEUE-013` `t` on the line goes to the tab of the review mission, and resumes a lost review mission first.
- `PROD-REVIEW-QUEUE-014` The review mission of the PR on the line gets the notification of a stop and the resume of a lost mission as each mission does, and the notification names the PR.
