# Flywheel

- `ARCH-FLYWHEEL-001` The Flywheel adapter runs the command of the user in a new tab, takes the first `chat.tree.created` fact of the folder after the tab opened as the chat of the tab, sends the first prompt to that chat over ACP, and gives the session when the chat took the prompt.
- `ARCH-FLYWHEEL-002` The Flywheel adapter delivers a fact with ACP `session/prompt` from a `flywheel --headless` process of its own, `deliver` returns when a `chat.entries.appended` fact of the chat holds the fact as a user message or Flywheel answers the prompt, and the process stays until Flywheel answers the prompt.
- `ARCH-FLYWHEEL-003` The Flywheel adapter reads the status of a chat from its `chat.turn` and `agent_input` facts, which `flywheel events search` gives in the folder of the mission.
- `ARCH-FLYWHEEL-004` The Flywheel adapter resumes a chat in a new tab of the TUI, where the user picks the chat with ctrl+s, and `deliver` and `status` reach the chat by its ID.
- `ARCH-FLYWHEEL-005` The Flywheel adapter answers a question with the chat command and `--headless --task <question> --jsonl`, and the answer is the `finalMessage` of the `chat.terminal` record.
- `ARCH-FLYWHEEL-006` The Flywheel adapter gives no status for a tab whose session it does not have yet, because Flywheel reports a status only for a chat, and Flywheel makes the chat of the tab when it starts.
