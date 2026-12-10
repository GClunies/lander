# board

The TUI board of Lander, drawn with OpenTUI and Solid. `tree.ts` gives the lines of the list. `lines.ts` gives the text of each line. `menu.ts` gives the keys and the lines of the config menu. `board.tsx` draws the lines and reads the keys.

The board watches the status of each mission that runs through the harness contract, and shows it on the line of its Issue or request. `shift+enter` starts a mission, `p` starts a plan mission for an Issue or a Project, and `t` goes to the Rex tab of a mission. `m` says yes to the merge of a ready PR whose Repo asks for the yes, and `c` shows the last texts that a mission posted. `tests/tui/board-mission.test.tsx` draws the board in the test process with the fake harness, so that no test opens a Rex tab.
