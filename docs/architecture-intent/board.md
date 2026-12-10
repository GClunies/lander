# Board

- `ARCH-BOARD-001` Only code in `src/board` imports `solid-js` or `@opentui/solid`.
- `ARCH-BOARD-002` The board reads its rows only through `src/core`, and `src/core` reads them only from SQLite.
- `ARCH-BOARD-003` The board finds a commit of another process with `PRAGMA data_version`, and then it reads all of its rows again.
