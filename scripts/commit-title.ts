export const types = ["build", "chore", "ci", "docs", "feat", "fix", "perf", "refactor", "revert", "style", "test"] as const;
const form = new RegExp(`^(${types.join("|")})\\([a-z0-9-]+\\)(!?): \\S`);

/**
 * Parses the title of a commit or a PR of the form `<type>(<scope>): <subject>`. A `!` before the colon marks a breaking change. Gives
 * undefined for a title of another form.
 */
export function parseTitle(title: string): { type: (typeof types)[number]; breaking: boolean } | undefined {
  const match = form.exec(title);
  const type = types.find((name) => name === match?.[1]);
  return type === undefined ? undefined : { type, breaking: match?.[2] === "!" };
}
