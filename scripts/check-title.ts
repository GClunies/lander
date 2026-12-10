const types = ["build", "chore", "ci", "docs", "feat", "fix", "perf", "refactor", "revert", "style", "test"];
const form = new RegExp(`^(${types.join("|")})\\([a-z0-9-]+\\): \\S`);
const title = process.argv[2] ?? "";

if (!form.test(title)) {
  console.error(`The title "${title}" does not have the form <type>(<scope>): <subject>.`);
  console.error(`<type> is one of: ${types.join(", ")}. <scope> uses lowercase letters, digits, and hyphens.`);
  process.exit(1);
}
