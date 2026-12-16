# Request

- `PROD-REQUEST-001` The first prompt for a request names the branch of the worktree of the mission, and it states that telemetry follows a PR only when its head branch is that branch.
- `PROD-REQUEST-002` A start for a PR makes one payload with no Issue, whose request is the name and the title of the PR, and writes the PR as the change PR of that payload with the CI and the review threads of its head, so telemetry follows the PR from the start and never finds it mergeable before it knows them.
- `PROD-REQUEST-003` The first prompt for a PR gives the PR with its body, states that telemetry follows this PR, names its head branch and the GitHub repository of that branch, asks the mission to bring that branch into its worktree, to push each change of the PR to it, and to open no new PR for this change, and states that telemetry follows another PR of the payload only when its head branch is the branch of the worktree.
