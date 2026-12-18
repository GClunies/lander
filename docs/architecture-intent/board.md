# Board

- `ARCH-BOARD-002` The board reads its rows only through `src/core`, and `src/core` reads them only from SQLite.
- `ARCH-BOARD-003` The board finds a commit of another process with `PRAGMA data_version`, and then it reads all of its rows again.
- `ARCH-BOARD-004` `src/cli/main.ts` imports `src/board/board.tsx` only to open the board, and `lander status` imports only `src/board/lines.ts` and `src/board/tree.ts`, which load no OpenTUI, so a command that draws no board does not load the OpenTUI library.
- `ARCH-BOARD-005` The board removes its copy of the OpenTUI library from the temp folder as soon as the library loads.
- `ARCH-BOARD-006` `src/board/theme.ts` gives the colors of the theme `system` as a pure function of the colors that the terminal reports, and the board gives the colors of its theme to each row and to the popup from one reactive source.
- `ARCH-BOARD-007` `src/board/writes.ts` runs the editor of a body between `suspend` and `resume` of the OpenTUI renderer, so the editor has the terminal, and the board reads its rows again after its own write, because `PRAGMA data_version` shows only the commits of other connections.
