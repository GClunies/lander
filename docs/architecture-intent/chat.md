# Chat

- `ARCH-CHAT-001` The chat calls only the `ask` operation of the harness contract, so no code path of the chat starts, stops, or changes work, except `/review <PR>`, which starts a review mission through `reviewByHand` of `src/telemetry/review/by-hand.ts`.
- `ARCH-CHAT-002` The board aborts the signal of a question that loads when a new question replaces it, and when the board quits.
- `ARCH-CHAT-003` A command of the chat box runs in Lander and sends nothing to the chat harness.
- `ARCH-CHAT-004` `chatSender` in `src/board/chat.ts` gives each text of the chat box to its command or to `ask`, and only `/review` writes rows.
