# QA

- `ARCH-QA-001` The stage `qa` gives the merge commit, its PR, and the rung where the commit waits for its QA report, so `recordQaReport` in `src/core/qa.ts` reads the live commit from the function `stage`, and the `deployment` row is the proof that the commit is live.
- `ARCH-QA-002` `src/cli/qa.ts` parses the evidence on stdin one time into typed `Evidence`, and the type `QaReport` holds one or more items of evidence.
- `ARCH-QA-003` The agent posts the evidence to the Issue, and Lander posts no text to a Tracker.
- `ARCH-QA-004` The close of an Issue and each status that Lander sets are the writes of Lander to a Tracker, and they go through the type `Writers` of `src/telemetry/tracker/write.ts`, which each test replaces with a fake.
- `ARCH-QA-005` A signal with the source ID `closed:<tracker>:<ID of the Issue in the Tracker>` records a close by Lander, so `writeTrackers` closes each Issue one time.
- `ARCH-QA-006` `linkPullRequest` writes a PR of an Issue or request that has a merged PR with the role `fix`.
