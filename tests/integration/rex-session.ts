/**
 * The ID of the Rex session where Lander opens a tab for the label: the first session, in the order of `rex ls`, whose label is the label
 * with case ignored. A run of an integration suite makes no Rex session, so it fails when no session has the label.
 */
export async function rexSessionId(label: string): Promise<string> {
  const { sessions } = (await Bun.$`rex ls --json`.json()) as { sessions: { session_id: string; label: string }[] };
  const session = sessions.find((each) => each.label.toLowerCase() === label.toLowerCase());
  if (session === undefined) throw new Error(`No Rex session has the label ${label}. Make it before the run: rex new '${label}'`);
  return session.session_id;
}
