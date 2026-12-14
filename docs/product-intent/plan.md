# Plan

- `PROD-PLAN-001` `p` on the board starts a plan mission for the selected Issue, or for the selected Project in the Repo of its group, and the board shows the result of the start in place of its keys until the next key.
- `PROD-PLAN-002` `lander mission plan <issue or project>` starts a plan mission for the Issue with that key or URL, or for the Project with that URL or title in the one Repo that has its Issues.
- `PROD-PLAN-003` A plan start opens one Rex tab in a new worktree of the Repo at its HEAD with no branch, in the data folder, with the `command` of the harness of `mission.harness`, and writes one `mission` row, one `plan` row, and no `payload` row.
- `PROD-PLAN-004` A plan start gives the `plan_skill` of the harness to the harness contract when the config names one, and with no `plan_skill` the harness plans in its own way.
- `PROD-PLAN-005` The first prompt gives the Issue with its body, or the Project with its Issues in the Repo, and states the result: each Issue of the plan has a goal and acceptance criteria in its Tracker, and for a Project each dependency is a blocked-by link there.
- `PROD-PLAN-006` The first prompt states that the mission changes no code and opens no PR, and that it splits the work into as many parallel parts as possible, and it states no method.
- `PROD-PLAN-007` A plan mission runs until a later mission executes its Issue, or an Issue of its Project in its Repo.
- `PROD-PLAN-008` A plan start fails with the reason and opens no tab for an Issue that has a mission or a plan mission, for a Project that has a plan mission in the Repo, and for a reference that matches no Issue and no Project, or more than one.
- `PROD-PLAN-009` The line of the Issue or of the Project of a plan mission shows `planning` and the status of the mission, and `t` moves the focus to its tab.
- `PROD-PLAN-010` A plan mission gets the notification of a stop and the resume of a lost mission as each mission does, and the notification names what it plans.
