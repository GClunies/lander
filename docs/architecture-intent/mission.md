# Mission

- `ARCH-MISSION-001` `launch` in `src/telemetry/launch.ts` is the one start of each kind of mission: it runs the checks of `lander doctor` for the Repo, makes the folder of the tab, starts the harness through the harness contract, and then writes the rows of the mission when the tab opens.
- `ARCH-MISSION-002` `recordMission` in `src/core/mission.ts` writes the `mission` row and the rows of its subject in one transaction: the `payload` rows, the `plan` row, or the `review_mission` row.
- `ARCH-MISSION-003` `readMissions` in `src/core/mission.ts` gives each mission that runs, of each kind, so the board and telemetry watch, notify, and resume each kind with one code path.
- `ARCH-MISSION-004` Each `git worktree add` of a Repo holds a lock of the kernel on a file in the data folder with `lockf`, so two starts from the board, `lander mission start`, or telemetry never add a worktree to one repo at the same time.
- `ARCH-MISSION-005` `prepareMission` reads the target of a start one time, so the question of the gate `start_project` and the start have the same payloads.
- `ARCH-MISSION-006` `watchMissions` in `src/telemetry/mission.ts` is the one watch of the status of the missions that run, for the board and for telemetry.
- `ARCH-MISSION-007` `goToMission` in `src/telemetry/mission.ts` is the one way to the tab of a mission, and its caller tells it if the mission is lost, so it waits for no status.
