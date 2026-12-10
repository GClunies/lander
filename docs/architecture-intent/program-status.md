# Program status

- `ARCH-PROGRAM-STATUS-001` `programStatuses` in `src/harness/program-status.ts` gives the status of a tab from its OSC 7501 records, for each adapter whose harness sends OSC 7501.
- `ARCH-PROGRAM-STATUS-002` A blocked record of any ID gives `needs_user` with the kind of the record as the reason, or with the reason `question` when the record has no kind.
- `ARCH-PROGRAM-STATUS-003` With no blocked record, the root record gives the status, so the record of a tool call does not change it, and a tab with no root record has no status yet.
- `ARCH-PROGRAM-STATUS-004` The states `idle`, `done`, and `error`, and each state that Rex does not know, give `idle`.
- `ARCH-PROGRAM-STATUS-005` Each `program_status_changed` event of the tab makes `programStatuses` read all records again with `com.superlogical.terminal.program_status`, after the first event of `rex events`, which is the connection of its client.
