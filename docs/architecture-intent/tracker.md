# Tracker

- `ARCH-TRACKER-001` Each Tracker parses its responses one time into the shape `TrackerIssue` of `src/telemetry/tracker/tracker.ts`, and one writer in `src/telemetry/tracker/issues.ts` writes the rows of both Trackers.
- `ARCH-TRACKER-002` Telemetry reads the open Issues of each GitHub repository and each Linear team of the config, and it reads again by ID each Issue that its source no longer gives as open and that was open or has a payload that is not in a final stage.
- `ARCH-TRACKER-003` A blocked-by link joins two Issues that have rows, so a blocker that is in no source of the config, or that closed before telemetry saw it, blocks nothing.
- `ARCH-TRACKER-004` Telemetry links a PR to an Issue only by typed data, the closing reference of GitHub or a PR attachment of Linear with the link kind `closes`, and it writes the PR as a change PR or a fix PR only when the Issue has a payload.
- `ARCH-TRACKER-005` Telemetry reads GitHub with the token of the `gh` CLI, and Linear through the Linear SDK with the API key that `linear auth token` gives.
