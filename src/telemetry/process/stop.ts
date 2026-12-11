/**
 * The stop of the telemetry process. On the first SIGTERM or SIGINT, it calls `stop`, and it exits with 0 when the promise of `stop`
 * ends. A second signal, or the end of `limit` milliseconds before that, exits with 1 at once.
 */
export function exitOnStop(stop: () => Promise<void>, limit: number): void {
  let stopping = false;
  const onSignal = () => {
    if (stopping) process.exit(1);
    stopping = true;
    setTimeout(() => process.exit(1), limit);
    void stop().then(() => process.exit(0));
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
}
