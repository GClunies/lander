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
  close_issue: withDefault(mode, "ask"),
});

/** The mode of each gate of one Repo. */
export type Gates = Parsed<typeof each>;
type Gate = keyof Gates;
type Layer<M> = Record<Gate, M | undefined>;

const gateNames = Object.keys(each.fields) as Gate[];
const defaults: Gates = each.parse({}, { file: "", key: "" });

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

/**
 * The `[gates]` table of `config.toml`: the gates that it sets for each Repo, and the table of each owner, "<owner>/*", and of each Repo,
 * "<owner>/<repo>", by its key in lowercase. A gate that no table sets has its default.
 */
export type UserGates = { each: Layer<Mode>; tables: ReadonlyMap<string, Layer<Mode>> };

const tableOf = layer(mode);
const scope = /^[\w.-]+\/(?:\*|[\w.-]+)$/;
const keyForm = `one of the keys ${quoted(gateNames)}, or a table for the Repos of one owner or for one Repo, for example [gates."crexi/*"] or [gates."crexi/data"]`;

export const userGates: Field<UserGates> & { fields: typeof each.fields; item: typeof tableOf } = {
  form: `a table with the keys ${quoted(gateNames)}, and tables such as [gates."crexi/*"] or [gates."crexi/data"]`,
  fields: each.fields,
  item: tableOf,
  parse(value, at) {
    const raw = value === undefined ? {} : isTable(value) ? value : fail(at, userGates.form);
    const own: Record<string, Mode | undefined> = {};
    const tables = new Map<string, Layer<Mode>>();
    for (const [key, inner] of Object.entries(raw)) {
      const name = key.toLowerCase();
      if (Object.hasOwn(each.fields, key)) own[key] = mode.parse(inner, child(at, key));
      else if (!scope.test(key)) fail(child(at, key), keyForm);
      else if (tables.has(name)) fail(child(at, `"${key}"`), "a key that no other table of [gates] has, because Lander matches the names of Repos in any case");
      else tables.set(name, tableOf.parse(inner, child(at, `"${key}"`)));
    }
    return { each: Object.fromEntries(gateNames.map((gate) => [gate, own[gate]])) as Layer<Mode>, tables };
  },
};

/** The file that sets the mode of a gate of a Repo: `config.toml`, the `.lander.toml` of the Repo, or none, so the gate has its default. */
export type GateSource = "config.toml" | ".lander.toml" | "default";

/** The mode of a gate, and the file that sets it. */
export type GateSetting = { mode: Mode; source: GateSource };

/**
 * The mode of one gate of the Repo "<owner>/<repo>", and the file that sets it. The most specific table of `config.toml` that sets the
 * gate wins: the table of the Repo, then the table of its owner, then `[gates]`. An "ask" in the `.lander.toml` of the Repo wins over all of them.
 */
function settingOf(user: UserGates, repo: string, asks: Partial<RepoGates>, gate: Gate): GateSetting {
  const name = repo.toLowerCase();
  const layers: [GateSource, Partial<Layer<Mode>> | undefined][] = [
    ["config.toml", user.each],
    ["config.toml", user.tables.get(`${name.split("/")[0]}/*`)],
    ["config.toml", user.tables.get(name)],
    [".lander.toml", asks],
  ];
  return layers.reduce<GateSetting>((current, [source, layer]) => {
    const set = layer?.[gate];
    return set === undefined ? current : { mode: set, source };
  }, { mode: defaults[gate], source: "default" });
}

/**
 * The mode of one gate of a Repo, and the file that sets it. A Repo can take the Issues of more than one GitHub repository, so the gate
 * is "ask" when the gates of one of them give "ask", and a file sets it when a file sets the "ask" of one of them. A Repo with no GitHub
 * repository matches no table of an owner or of a Repo, and a Repo with no gate keys, for example one that left the config, gets `[gates]`.
 */
export function gateSettingOf(user: UserGates, repo: { readonly github: readonly string[] } & Partial<RepoGates>, gate: Gate): GateSetting {
  const names = repo.github.length === 0 ? [""] : repo.github;
  const rank = ({ mode, source }: GateSetting) => (mode === "ask" ? 2 : 0) + (source === "default" ? 0 : 1);
  return names.map((name) => settingOf(user, name, repo, gate)).reduce((winner, setting) => (rank(setting) > rank(winner) ? setting : winner));
}

/** The mode of one gate of a Repo of the config, as `gateSettingOf` gives it. */
export function gateOf(user: UserGates, repo: { readonly github: readonly string[] } & RepoGates, gate: Gate): Mode {
  return gateSettingOf(user, repo, gate).mode;
}

/** The gates of the Repo "<owner>/<repo>", each as `gateSettingOf` gives it for a Repo with that one GitHub repository. */
export function gatesOf(user: UserGates, repo: string, asks: RepoGates): Gates {
  return Object.fromEntries(gateNames.map((gate) => [gate, settingOf(user, repo, asks, gate).mode])) as Gates;
}
