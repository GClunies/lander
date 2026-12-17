# Merge

- `ARCH-MERGE-001` The stage `mergeable` comes from the pure function `stage`, and `withMergeGate` in `src/core/merge.ts` adds the wait for the yes of the user to its reason outside that function.
- `ARCH-MERGE-002` A `comment` row is a text of an agent when GitHub gives `viewerDidAuthor` for it on a change PR or a fix PR of an Issue or request of the agent, or on a promotion PR that carries an Issue or request of the agent, at or after the start of the agent, and on a promotion PR it is a text of the newest such agent.
- `ARCH-MERGE-003` A `required_check` row comes from `isRequired` on a check run of the head commit, and telemetry never removes one, so a new head commit waits for each required check.
- `ARCH-MERGE-004` The mergeable fact is a `signal` row with the source ID `mergeable:<owner>/<name>#<number>:<head commit>`, and `recordMergeableFacts` writes it on each reconcile of telemetry.
