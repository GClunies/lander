# Flywheel

- `ARCH-FLYWHEEL-001` The Flywheel adapter runs the command of the user in a new tab, takes the first `chat.tree.created` fact of the folder after the tab opened as the chat of the tab, sends the first prompt to that chat over ACP, and gives the session when the chat took the prompt.
- `ARCH-FLYWHEEL-002` The Flywheel adapter delivers a fact with ACP `session/prompt` from a `flywheel --headless` process of its own, `deliver` returns when a `chat.entries.appended` fact of the chat holds the fact as a user message or Flywheel answers the prompt, and the process ends when `deliver` returns, while the turn that took the fact runs on in Flywheel.
- `ARCH-FLYWHEEL-003` The Flywheel adapter reads the status with `programStatuses` from the OSC 7501 records that Flywheel sends to the tab, through `rex events`, so a tab has a status also before its chat exists.
- `ARCH-FLYWHEEL-004` The Flywheel adapter resumes a chat in a new tab of the TUI: after the first status of the TUI, it types ctrl+s, the ID of the chat, and Enter, each in a write of its own, so the session picker opens the chat in the tab, and `deliver` reaches the chat by its ID.
