# Chat

- `ARCH-CHAT-001` The chat calls only the `ask` operation of the harness contract, so no code path of the chat starts, stops, or changes work.
- `ARCH-CHAT-002` The board aborts the signal of a question that loads when a new question replaces it, and when the board quits.
- `ARCH-CHAT-003` A command of the chat box runs in Lander and sends nothing to the chat harness.
