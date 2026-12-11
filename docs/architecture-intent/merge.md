# Merge

- `ARCH-MERGE-001` The stage `mergeable` comes from the pure function `stage`, and `withMergeGate` in `src/core/merge.ts` adds the wait for the yes of the user to its reason outside that function.
- `ARCH-MERGE-002` A `comment` row is a text of a mission when GitHub gives `viewerDidAuthor` for it on a change PR or a fix PR of a payload of the mission, or on a promotion PR that carries a payload of the mission, at or after the start of the mission, and on a promotion PR it is a text of the newest such mission.
- `ARCH-MERGE-003` A `required_check` row comes from `isRequired` on a check run of the head commit, and telemetry never removes one, so a new head commit waits for each required check.
- `ARCH-MERGE-004` The mergeable fact is a `signal` row with the source ID `mergeable:<owner>/<name>#<number>:<head commit>`, and `recordMergeableFacts` writes it on each reconcile of telemetry.
