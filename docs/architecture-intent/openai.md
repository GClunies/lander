# OpenAI

- `ARCH-OPENAI-001` The OpenAI adapter runs the command of the user in a new tab with `-C`, the folder, and the first prompt, and the session of the tab is the first thread in the folder that `thread/list` of `codex app-server` gives at or after the time that the tab opened.
- `ARCH-OPENAI-002` The session of `start` is the thread of the tab, and it fails when the program of the tab exits first, because Codex makes no thread while its trust dialog waits for the user.
- `ARCH-OPENAI-003` The OpenAI adapter puts the skill at the start of the first prompt as a `$` mention, for example `$grilling`.
- `ARCH-OPENAI-004` The OpenAI adapter resumes a thread in a new tab with the command of the user, `resume`, and the thread ID, and `resume` returns when Codex reports its first status, because Codex can run a queued fact before it reports a status and then reports no turn for that fact.
- `ARCH-OPENAI-005` The OpenAI adapter delivers a fact with `codex queue --thread <id> --message <fact>`, and Codex takes the fact in a turn of its own after the turn that runs.
- `ARCH-OPENAI-006` The OpenAI adapter reads the status with `programStatuses` from the OSC 7501 records that Codex sends to the tab.
- `ARCH-OPENAI-007` The OpenAI adapter answers a question with the chat command and `exec --ephemeral --json <question>`, and the answer is the text of the last `agent_message` item.
