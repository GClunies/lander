import { parseTitle, types } from "./commit-title.ts";

const title = process.argv[2] ?? "";

if (parseTitle(title) === undefined) {
  console.error(`The title "${title}" does not have the form <type>(<scope>): <subject>, or <type>(<scope>)!: <subject> for a breaking change.`);
  console.error(`<type> is one of: ${types.join(", ")}. <scope> uses lowercase letters, digits, and hyphens.`);
  process.exit(1);
}
