# board

The TUI board of Lander, drawn with OpenTUI and Solid. `tree.ts` gives the lines of the list. `lines.ts` gives the text of each line. `menu.ts` gives the keys and the lines of the config menu. `chat.ts` asks the chat harness a question with the lines of the board as context, and gives the lines of the chat box. `board.tsx` draws the lines and reads the keys.

The board watches the status of each mission that runs through the harness contract, and shows it on the line of its Issue or request. `shift+enter` starts a mission for an Issue, or for a Project after a yes when the gate `start_project` asks. `p` starts a plan mission for an Issue or a Project, and `t` goes to the Rex tab of a mission. `m` says yes to the merge of a ready PR whose Repo asks for the yes, and `w` shows the last texts that a mission wrote. `tests/tui/board-mission.test.tsx` draws the board in the test process with the fake harness, so that no test opens a Rex tab.
