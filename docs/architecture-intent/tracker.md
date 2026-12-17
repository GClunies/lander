# Tracker

- `ARCH-TRACKER-001` Each Tracker parses its responses one time into the shape `TrackerIssue` of `src/telemetry/tracker/tracker.ts`, and one writer in `src/telemetry/tracker/issues.ts` writes the rows of both Trackers.
- `ARCH-TRACKER-002` Telemetry reads the open Issues of each GitHub repository and each Linear team of the config, and it reads again by ID each Issue that its source no longer gives as open and that was open or has a `work` row and is not in a final stage.
- `ARCH-TRACKER-003` A blocked-by link joins two Issues that have rows, so a blocker that is in no source of the config, or that closed before telemetry saw it, blocks nothing.
- `ARCH-TRACKER-004` Telemetry links a PR to an Issue only by typed data, the closing reference of GitHub or a PR attachment of Linear with the link kind `closes`, and it writes the PR as a change PR or a fix PR only when the Issue has a `work` row.
- `ARCH-TRACKER-005` Telemetry reads GitHub with the token of the `gh` CLI, and Linear through the Linear SDK with the API key that `linear auth token` gives.
- `ARCH-TRACKER-006` A signal with the source ID `status:<tracker>:<ID of the Issue>:<ID of the rung>:<merge commit>` records the status that Lander set on an Issue, so `writeTrackers` sets each status one time for a merge commit and a rung, and only while the stage of the Issue is `qa` on that rung.
- `ARCH-TRACKER-007` The write of a status and `lander doctor` match the name of a status exactly, so the write reads each option of the Status field of each open GitHub Project of the Issue and picks the one with the name, because the `names` filter of GitHub matches in any case.
- `ARCH-TRACKER-008` A signal with the source ID `landed_status:<tracker>:<ID of the Issue>` records the status that `landedStatuses` of `src/telemetry/tracker/statuses.ts` gives for the Tracker, which `writeTrackers` sets one time when the Issue is landed, only on an Issue that has a signal with a source ID that starts with `status:`.
