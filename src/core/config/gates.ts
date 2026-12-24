import { child, choice, type Field, fail, isTable, optional, type Parsed, quoted, table, withDefault } from "./field.ts";

const mode = choice(["ask", "auto"]);
type Mode = Parsed<typeof mode>;

/** The gates of each Repo when `config.toml` sets none. A gate is a stop that Lander adds: "ask" waits for the yes of the user, and "auto" goes on. */
const each = table({
  merge: withDefault(mode, "ask"),
  promote_prod: withDefault(mode, "ask"),
  start_project: withDefault(mode, "ask"),
  post_review: withDefault(mode, "ask"),
  end_agent: withDefault(mode, "ask"),
});

/** The mode of each gate of one Repo. */
export type Gates = Parsed<typeof each>;
type Gate = keyof Gates;
type Layer<M> = Record<Gate, M | undefined>;

const gateNames = Object.keys(each.fields) as Gate[];

/** A table that sets some of the gates. A gate that the table does not set is undefined. */
function layer<M>(value: Field<M>) {
  return table(Object.fromEntries(gateNames.map((gate) => [gate, optional(value)])) as Record<Gate, Field<M | undefined>>);
}

const ask: Field<"ask"> = {
  form: '"ask", because only config.toml can set a gate to "auto"',
  parse: (value, at) => (value === "ask" ? value : fail(at, ask.form)),
};

/** The gate keys of `.lander.toml`. A Repo can set a gate to "ask". */
export const repoGates = layer(ask).fields;
type RepoGates = Layer<"ask">;

/** The `[gates]` table of `config.toml`: the gates of each Repo, and the table of each owner, "<owner>/*", and of each Repo, "<owner>/<repo>", by its key in lowercase. */
export type UserGates = { each: Gates; tables: ReadonlyMap<string, Layer<Mode>> };

const tableOf = layer(mode);
const scope = /^[\w.-]+\/(?:\*|[\w.-]+)$/;
const keyForm = `one of the keys ${quoted(gateNames)}, or a table for the Repos of one owner or for one Repo, for example [gates."crexi/*"] or [gates."crexi/data"]`;

export const userGates: Field<UserGates> & { fields: typeof each.fields; item: typeof tableOf } = {
  form: `a table with the keys ${quoted(gateNames)}, and tables such as [gates."crexi/*"] or [gates."crexi/data"]`,
  fields: each.fields,
  item: tableOf,
  parse(value, at) {
    const raw = value === undefined ? {} : isTable(value) ? value : fail(at, userGates.form);
    const own: Record<string, unknown> = {};
    const tables = new Map<string, Layer<Mode>>();
    for (const [key, inner] of Object.entries(raw)) {
      const name = key.toLowerCase();
      if (Object.hasOwn(each.fields, key)) own[key] = inner;
      else if (!scope.test(key)) fail(child(at, key), keyForm);
      else if (tables.has(name)) fail(child(at, `"${key}"`), "a key that no other table of [gates] has, because Lander matches the names of Repos in any case");
      else tables.set(name, tableOf.parse(inner, child(at, `"${key}"`)));
    }
    return { each: each.parse(own, at), tables };
  },
};

/**
 * The mode of one gate of a Repo of the config. A Repo can take the Issues of more than one GitHub repository, so the gate
 * is "ask" when the gates of one of them give "ask". A Repo with no GitHub repository matches no table of an owner or of a Repo.
 */
export function gateOf(user: UserGates, repo: { readonly github: readonly string[] } & RepoGates, gate: Gate): Mode {
  const names = repo.github.length === 0 ? [""] : repo.github;
  return names.some((name) => gatesOf(user, name, repo)[gate] === "ask") ? "ask" : "auto";
}

/**
 * The gates of the Repo "<owner>/<repo>". Key by key, the most specific table of `config.toml` that sets a gate wins:
 * the table of the Repo, then the table of its owner, then `[gates]`. An "ask" in the `.lander.toml` of the Repo wins over all of them.
 */
export function gatesOf(user: UserGates, repo: string, asks: RepoGates): Gates {
  const name = repo.toLowerCase();
  const layers = [user.tables.get(`${name.split("/")[0]}/*`), user.tables.get(name), asks];
  const modeOf = (gate: Gate) => layers.reduce<Mode>((current, layer) => layer?.[gate] ?? current, user.each[gate]);
  return Object.fromEntries(gateNames.map((gate) => [gate, modeOf(gate)])) as Gates;
}
