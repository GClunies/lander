# Review queue

- `ARCH-REVIEW-QUEUE-001` `pollReviewQueue` in `src/telemetry/review/poll.ts` reads the open PRs of each GitHub repository of the config with the GraphQL API, and parses each response one time into its shape.
- `ARCH-REVIEW-QUEUE-002` Telemetry knows that the signed-in user opened a PR only from the `viewer` login of the response and the `author` login of the PR, and it writes no row for that PR.
- `ARCH-REVIEW-QUEUE-003` A `review_candidate` row holds the facts of GitHub that the queue needs: the title, the author, the user and the teams that the PR asks for a review, whether the user has a submitted review, and the changed paths.
- `ARCH-REVIEW-QUEUE-004` The order of the queue is a pure function of the rows and the rules in `src/core/review-queue.ts`, and no column stores the place of a PR in the queue.
- `ARCH-REVIEW-QUEUE-005` A skip is a `review_skip` row, and a review mission is a `mission` row with one `review_mission` row and no `payload` row, because a review has no PR of its own and no climb.
- `ARCH-REVIEW-QUEUE-006` A review starts with `start` of the harness contract, and then closes the tab of the review before it with `closeTab` of `src/harness/rex.ts`, as `docs/harness-spike.md` recommends.
- `ARCH-REVIEW-QUEUE-007` Lander posts nothing to GitHub for a review, and the review mission posts the review after the yes, or by itself with `post_review = "auto"`.
- `ARCH-REVIEW-QUEUE-008` `readMissions` gives the review mission of the PR that the queue shows, and no review mission before it, because the next review closes the tab of the review before it.
