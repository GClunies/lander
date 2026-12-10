# Program status

- `ARCH-PROGRAM-STATUS-001` `programStatuses` in `src/harness/program-status.ts` gives the status of a tab from its OSC 7501 records, for each adapter whose harness sends OSC 7501.
- `ARCH-PROGRAM-STATUS-002` A blocked record of any ID gives `needs_user` with the kind of the record as the reason, or with the reason `question` when the record has no kind.
- `ARCH-PROGRAM-STATUS-003` With no blocked record, the root record gives the status, so the record of a tool call does not change it, and a tab with no root record has no status, so `programStatuses` gives no status before the first report of the program.
- `ARCH-PROGRAM-STATUS-004` The states `idle`, `done`, and `error`, and each other state, give `idle`.
- `ARCH-PROGRAM-STATUS-005` `programStatuses` reads all records one time with `com.superlogical.terminal.program_status` after the first event of `rex events`, which is the connection of its client, and then it applies each `program_status_changed` and `program_status_removed` event of the tab to the records that it holds, so it loses no change.
- `ARCH-PROGRAM-STATUS-006` A `program_status_changed` event that is older than the record that `programStatuses` holds changes no record, because the first read already holds that change.
- `ARCH-PROGRAM-STATUS-007` A `program_status_removed` event removes each record in its `ids`, which list the records below a cleared record too, and each record of the tab for a clear with no ID or when the program exits.
