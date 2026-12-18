# Tracker

- `PROD-TRACKER-001` The config states the GitHub repositories and the Linear teams of each Repo, and each of them belongs to one Repo.
- `PROD-TRACKER-002` The board shows each open Issue of the GitHub repositories and the Linear teams of a Repo under that Repo, with its Project and its blocked-by links from the Tracker.
- `PROD-TRACKER-008` An Issue is open only while the last successful read of the open Issues of its source gives it, so a closed, deleted, moved, trashed, or archived Issue with no work leaves the board on the next poll, an Issue with work stays on the board after it closes, and one Issue that the Tracker no longer has stops no other Issue from updating.
- `PROD-TRACKER-003` When the merge commit of an Issue is live on a rung with a `status`, Lander sets that status on the Issue, open or closed: the workflow state of the Linear Issue, or the Status field of each item of the GitHub Issue in an open Project whose Status field has an option with that name.
- `PROD-TRACKER-004` Lander sets each status one time for a merge commit and a rung, so a status that a person sets after the write stays, and the merge commit of a fix PR sets each status again.
- `PROD-TRACKER-005` Lander reads the state of an Issue only as open or closed, so a status that Lander or a person sets moves no Issue or request.
- `PROD-TRACKER-006` A GitHub Issue in no open Project gets no status, and a write of a status that fails gives a warning, and the next poll tries again.
- `PROD-TRACKER-007` When a GitHub Issue is landed and a rung of its Repo has a `status`, Lander sets the status "Done", the default option of a GitHub Project, on the Issue one time, open or closed, in the same way as a `status`, and a Linear Issue gets no status at landed, because Lander closes it in a done state of its team.
