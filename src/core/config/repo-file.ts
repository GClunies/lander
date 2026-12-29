import { rungNames } from "../rows.ts";
import { child, choice, type Field, fail, isTable, list, optional, type Parsed, quoted, table, text } from "./field.ts";
import { repoBranchPrefix } from "./branch-prefix.ts";
import { repoGates } from "./gates.ts";
import type { KindName, Part, Strategy } from "./kind.ts";
import { kinds } from "./kinds.ts";

/** A table with a `kind` key, parsed by the kind module of that part and that kind. */
function strategy<P extends Part>(part: P, defaultKind?: KindName<P>): Field<Strategy<P>> {
  const byName = new Map(kinds.filter((kind) => kind.part === part).map((kind) => [kind.name, kind.settings]));
  const kindForm = `one of ${quoted([...byName.keys()])}`;
  const form = `a table with kind = ${kindForm}`;
  return {
    form,
    parse(value, at) {
      const raw = value === undefined && defaultKind !== undefined ? { kind: defaultKind } : value;
      if (!isTable(raw)) return fail(at, form);
      const settings = typeof raw.kind === "string" ? byName.get(raw.kind) : undefined;
      if (settings === undefined) return fail(child(at, "kind"), kindForm);
      // The kind module typed its table when it added its kind to the interface of its part.
      return settings.parse(raw, at) as Strategy<P>;
    },
  };
}

const rung = table({
  name: choice(rungNames),
  live: list(strategy("live"), 'a list of one or more live strategies, for example live = [{ kind = "branch", branch = "main" }]', 1),
  promote: strategy("promote"),
  qa: strategy("qa", "skill"),
  status: optional(text('the name of a status of the Tracker, for example "In QA (staging)"')),
  qa_check: optional(text('a command that checks the live deploy after a QA pass, for example "./scripts/check-staging.sh"')),
});

const rungList = list(rung, "a list of rungs, for example rungs = [] for a Repo with no deploy target");

/** The rungs of a Repo, in the order of the climb. */
const rungs: typeof rungList = {
  ...rungList,
  parse(value, at) {
    const parsed = rungList.parse(value, at);
    parsed.forEach(({ name }, index) => {
      const previous = parsed[index - 1]?.name;
      if (previous !== undefined && rungNames.indexOf(name) <= rungNames.indexOf(previous)) {
        fail(child(child(at, index), "name"), `a name after "${previous}", because the rungs go in the order ${quoted(rungNames)}, each one time`);
      }
    });
    return parsed;
  },
};

/** The keys of `.lander.toml` in a Repo: its rungs, the branch prefix of its agents, and each gate that it sets to "ask". The team commits this file. */
export const repoFile = table({ rungs, branch_prefix: repoBranchPrefix, ...repoGates });

export type RepoSettings = Parsed<typeof repoFile>;
