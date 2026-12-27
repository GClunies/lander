/** One notification of an agent that needs the user, or of an agent that ended by itself. */
export type Notification = { readonly title: string; readonly message: string };

/** Whether the time of day of `time` on the clock of the Mac is in the quiet time. A quiet time can go past midnight. */
export function isQuiet(quiet: { from: number; to: number } | undefined, time: number): boolean {
  if (quiet === undefined) return false;
  const date = new Date(time);
  const minute = date.getHours() * 60 + date.getMinutes();
  return quiet.from <= quiet.to ? minute >= quiet.from && minute < quiet.to : minute >= quiet.from || minute < quiet.to;
}
