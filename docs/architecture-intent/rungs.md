# Rungs

- `ARCH-RUNGS-001` A kind module in `src/core/config/kinds` gives what its kind does, so no other code lists the kinds or branches on a kind name: a live kind tells with `holds` whether a commit is on the rung, a promote kind gives its `preference` and, for a promotion PR, the open PRs that promote, and a qa kind gives its `preference` from its strategy and the `qa_skill` of the harness.
- `ARCH-RUNGS-002` A kind reads GitHub and the Repo only through the `Facts` of `src/core/config/kind.ts`, and `src/telemetry/rungs.ts` gives them with one GitHub request at a time.
- `ARCH-RUNGS-003` The stages `merged` and `qa-passed` give the merge commit, its PR, and the rung that the commit climbs to next, so telemetry and the board read the next rung from the function `stage`.
- `ARCH-RUNGS-004` Only telemetry writes a `deployment` row, one time for a rung and a commit, when each `live` strategy of the rung holds for the commit.
- `ARCH-RUNGS-005` `withPromoteGate` in `src/core/promote.ts` adds the wait for the yes of the user to the reason outside the function `stage`, and a `promote_yes` row holds the yes of the user to the promotion of one commit to one rung.
- `ARCH-RUNGS-006` The fact that a commit can go to a rung is a `signal` row with the source ID `promote:<rung ID>:<commit>`, and `recordPromoteFacts` writes it on each reconcile of telemetry.
- `ARCH-RUNGS-007` Lander does no promotion itself: the first prompt states the promotion that the team prefers, and telemetry states when a commit can go to a rung.
