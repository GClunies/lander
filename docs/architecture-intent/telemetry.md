# Telemetry

- `ARCH-TELEMETRY-001` Telemetry gives the new signals of a mission to its adapter in one message at a time, in the order that it saw them, and it gives the next message when `deliver` returns, so a signal that comes while a turn of the mission runs goes to the mission in that turn.
- `ARCH-TELEMETRY-002` A step of a poll that reads GitHub after it reads a payload or a PR reads that row again in the transaction of its write, and it writes nothing for a row that the cleanup of a failed start removed in that time.
