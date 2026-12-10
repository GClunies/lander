# Harness

- `ARCH-HARNESS-001` The interface `HarnessAdapter` in `src/harness/contract.ts` is the one contract of each adapter, with the operations start, resume, deliver, status, ask, and probes.
- `ARCH-HARNESS-002` `start` opens one Rex tab in the folder, gives the first prompt and the optional skill to the harness, and returns when the harness has a session ID.
- `ARCH-HARNESS-003` `resume` opens a new Rex tab on an earlier session, with the history of the session.
- `ARCH-HARNESS-004` `deliver` gives one fact to a session while the session is working or idle.
- `ARCH-HARNESS-005` `status` gives the status now and then each change, and it ends when the program of the tab exits, or at once when the tab is gone.
- `ARCH-HARNESS-006` `ask` answers one question with no Rex tab, and it changes no file.
- `ARCH-HARNESS-007` `probes` gives one fixed fact about the harness: whether it has subagents, and whether each subagent gets its own worktree or gets one only on request.
- `ARCH-HARNESS-008` An adapter uses ACP for an operation only where `docs/harness-spike.md` shows that the ACP client and the Rex tab share one chat, and the record shows this only for Flywheel.
- `ARCH-HARNESS-009` An adapter whose harness sends OSC 7501 reads the status from the `program_status_changed` events of `rex events`, and another adapter reads the typed events of its harness.
- `ARCH-HARNESS-010` An adapter maps the OSC 7501 states `idle` and `done` to `idle`, `working` to `working`, and `blocked` to `needs_user` with the `kind` of the record as the reason.
- `ARCH-HARNESS-011` An adapter learns that the program of a tab exited from the `child_exited` event of `rex events`.
- `ARCH-HARNESS-012` An adapter whose harness has no channel of its own to a running session delivers a fact with `com.superlogical.terminal.write`.
- `ARCH-HARNESS-013` An adapter resumes a session by the session ID that Lander stored, and not by the OSC 7577 record, because Flywheel and Codex send no OSC 7577 record.
- `ARCH-HARNESS-014` Each adapter passes the contract test suite `testContract` in `tests/harness/contract.ts`, and the fake adapter in `tests/harness/fake.ts` passes it with no real harness.
- `ARCH-HARNESS-015` Each adapter module exports one registration that holds the name of its harness and its adapter.
- `ARCH-HARNESS-016` Code outside the adapters gets an adapter only from `registry` in `src/harness/registry.ts`, by a harness name, and never branches on the name.
- `ARCH-HARNESS-017` The names in the registry have the type `HarnessName` of `src/core/config/user-file.ts`, which are the harness names of the configuration.
