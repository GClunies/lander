import { type Field, text } from "./field.ts";

/** The start of the branch of each agent worktree, used as written: "gclunies/" gives "gclunies/248", and "gclunies-" gives "gclunies-248". */
export const branchPrefix = text('a branch prefix, for example "lander/" or "gclunies-"');

/** The `branch_prefix` key of `.lander.toml`. Only an absent key has no value, so a blank prefix fails as it does in `config.toml`. */
export const repoBranchPrefix: Field<string | undefined> = {
  form: branchPrefix.form,
  parse: (value, at) => (value === undefined ? undefined : branchPrefix.parse(value, at)),
};

/** The branch prefix of a Repo, and the file that sets it. `config.toml` also stands for the default "lander/" of `agent.branch_prefix`. */
export type BranchPrefix = { readonly prefix: string; readonly source: "config.toml" | ".lander.toml" };

/** The branch prefix of a Repo: the `branch_prefix` of its `.lander.toml` when it sets one, and else `agent.branch_prefix` of `config.toml`. */
export function branchPrefixOf(agent: { readonly branch_prefix: string }, repo: { readonly branch_prefix?: string | undefined }): BranchPrefix {
  return repo.branch_prefix === undefined ? { prefix: agent.branch_prefix, source: "config.toml" } : { prefix: repo.branch_prefix, source: ".lander.toml" };
}
