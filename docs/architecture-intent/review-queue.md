# Review queue

- `ARCH-REVIEW-QUEUE-001` `pollReviewQueue` in `src/telemetry/review/poll.ts` reads the open PRs of each GitHub repository of the config with the GraphQL API, or with `enabled = false` only of each repository with a review by hand that runs, and parses each response one time into its shape.
- `ARCH-REVIEW-QUEUE-002` Telemetry knows that the signed-in user opened a PR only from the `viewer` login of the response and the `author` login of the PR, and it writes that fact as `mine` in the row of the PR.
- `ARCH-REVIEW-QUEUE-003` A `review_candidate` row holds the facts of GitHub that the queue needs: the title, the author, whether the user opened the PR, the user and the teams that the PR asks for a review, the time of the submitted review of the user, and the changed paths.
- `ARCH-REVIEW-QUEUE-004` The order of the queue is a pure function of the rows and the rules in `src/core/review-queue.ts`, and no column stores the place of a PR in the queue.
- `ARCH-REVIEW-QUEUE-005` A skip is a `review_skip` row, and a review mission is a `mission` row with one `review_mission` row and no `payload` row, because a review has no PR of its own and no climb.
- `ARCH-REVIEW-QUEUE-006` A review of the queue starts with `start` of the harness contract, and then closes the tab of the review of the queue before it with `closeTab` of `src/harness/rex.ts`, as `docs/harness-spike.md` recommends.
- `ARCH-REVIEW-QUEUE-007` Lander posts nothing to GitHub for a review, and the review mission posts the review after the yes, or by itself with `post_review = "auto"`.
- `ARCH-REVIEW-QUEUE-008` `readMissions` gives the review mission of the PR that the queue shows and each review by hand that runs, and no review of the queue before it, because the next review of the queue closes the tab of the review of the queue before it.
- `ARCH-REVIEW-QUEUE-009` A review by hand is a review mission whose `review_mission` row has `by_hand = 1`, and `src/core/review-queue.ts` gives the reviews by hand that run from the rows, so no column stores whether a review by hand runs.
- `ARCH-REVIEW-QUEUE-010` `reviewByHand` in `src/telemetry/review/by-hand.ts` reads the PR with one GraphQL request, writes its `review_candidate` row, and starts the review with `startReview`, which closes no tab for a review by hand.
- `ARCH-REVIEW-QUEUE-011` GitHub gives a PR that does not exist as GraphQL errors of the type `NOT_FOUND`, and the client throws `NotFound` for them, so no code reads the text of an error.
- `ARCH-REVIEW-QUEUE-012` The board starts the read of `/review` from the key and draws its result when the read ends, so no frame and no key waits for GitHub.
- `ARCH-REVIEW-QUEUE-013` `startReview` claims the PR with a `review_claim` row in one immediate transaction that also reads the review missions that run, before the tab opens, and it removes the claim when it wrote the `mission` row or failed, so the board, `lander review`, and the queue line never start two missions for one PR.
