# Chat

- `PROD-CHAT-001` The bottom of the board has one chat box, and `tab` moves the focus to the chat box and back to the board.
- `PROD-CHAT-002` The chat box is three lines high while it holds only its input line, and it grows with its content up to `chat.height_percent` percent of the board height, and leaves the header and at least one line of the list.
- `PROD-CHAT-003` `+` and `-` raise and lower the largest height of the chat box by 10 percent of the board height, from 10 to 90 percent, for this run only.
- `PROD-CHAT-004` `c` hides the chat box and shows it again for this run only, and `tab` also shows a hidden chat box.
- `PROD-CHAT-005` In the chat box, `enter` sends each text that is not a command of the chat to the `ask` operation of the harness of `chat.harness`, with the command of `chat.command`.
- `PROD-CHAT-006` The question has each Repo, Project, Issue, and payload of the board as context, each with its stage, the reason, and the status of its mission.
- `PROD-CHAT-007` The chat runs its command in the folder of the Repo of the selected line.
- `PROD-CHAT-008` The chat box shows the last question with the start of its answer or the error of the harness, and a new question stops and replaces the last one.
- `PROD-CHAT-009` The keys of the board work while an answer loads, and `q` stops the question that loads.
- `PROD-CHAT-010` The chat only answers, so it never starts, stops, or changes a mission, a payload, an Issue, or a PR, and `/review <PR>` is the one command of the chat that starts work.
- `PROD-CHAT-011` `/` at the start of the chat box lists each command of the chat whose name starts with the text, with one line of help, and the commands are `/lander-setup` and `/review`.
- `PROD-CHAT-012` For `/review <PR>`, the chat box shows that the check of the PR runs and then the result in one line, and the keys of the board work while the check runs.
