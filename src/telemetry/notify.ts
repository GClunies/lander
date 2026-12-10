/** One notification of a mission that needs the user. */
export type Notification = { readonly title: string; readonly message: string };

const script = ["on run argv", "display notification (item 2 of argv) with title (item 1 of argv)", "end run"];

/** Sends the notification to the Notification Center of macOS with `osascript`, which macOS ships. The text goes to the script as arguments, so no text of a harness runs as AppleScript. */
export async function notifyMacOS({ title, message }: Notification): Promise<void> {
  const run = Bun.spawn(["osascript", ...script.flatMap((line) => ["-e", line]), title, message], { stdout: "ignore", stderr: "pipe" });
  const [errors, code] = await Promise.all([run.stderr.text(), run.exited]);
  if (code !== 0) throw new Error(`osascript could not send the notification: ${errors.trim()}`);
}

/** Whether the time of day of `time` on the clock of the Mac is in the quiet time. A quiet time can go past midnight. */
export function isQuiet(quiet: { from: number; to: number } | undefined, time: number): boolean {
  if (quiet === undefined) return false;
  const date = new Date(time);
  const minute = date.getHours() * 60 + date.getMinutes();
  return quiet.from <= quiet.to ? minute >= quiet.from && minute < quiet.to : minute >= quiet.from || minute < quiet.to;
}
