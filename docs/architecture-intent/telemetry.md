# Telemetry

- `ARCH-TELEMETRY-001` Telemetry gives the new signals of a mission to its adapter in one message at a time, in the order that it saw them, and it gives the next message when `deliver` returns, so a signal that comes while a turn of the mission runs goes to the mission in that turn.
