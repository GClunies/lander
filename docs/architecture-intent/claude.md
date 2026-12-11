# Claude

- `ARCH-CLAUDE-001` The Claude adapter runs the command of the user in a new tab with `--session-id`, a new UUID, and the first prompt, and it puts a skill at the start of the first prompt as `/<skill>`.
- `ARCH-CLAUDE-002` The session of `start` comes when Claude reports the turn of the first prompt, because Claude reports idle before it takes the first prompt, and in a new folder it asks the user to trust the folder first.
- `ARCH-CLAUDE-003` The Claude adapter resumes a session with the command of the user and `--resume` with the session ID, and `resume` returns when Claude reports its first status.
- `ARCH-CLAUDE-004` The Claude adapter delivers a fact with `com.superlogical.terminal.write` as a bracketed paste, and then it sends Enter in a second write.
- `ARCH-CLAUDE-005` The Claude adapter answers a question with the chat command and `-p --no-session-persistence --output-format json`, and the answer is the `result` of the JSON that Claude prints.
