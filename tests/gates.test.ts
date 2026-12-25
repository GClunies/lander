import { expect, test } from "bun:test";
import * as fc from "fast-check";
import { gateOf, gateSettingOf, gatesOf } from "../src/core/config/gates.ts";
import { repoFile } from "../src/core/config/repo-file.ts";
import { userFile } from "../src/core/config/user-file.ts";

const gateNames = ["merge", "promote_prod", "start_project", "post_review", "end_agent"] as const;
type Gate = (typeof gateNames)[number];
type Mode = "ask" | "auto";
type SomeGates = { [G in Gate]?: Mode };

/** The defaults of the Brief, for a gate that no table sets. */
const defaults = { merge: "ask", promote_prod: "ask", start_project: "ask", post_review: "ask", end_agent: "ask" } as const;

const configAt = { file: "config.toml", key: "" };

/** Parses the `[gates]` table of config.toml and the gate keys of a .lander.toml, as TOML gives them. */
function parse(gates: Record<string, unknown>, lander: Record<string, unknown>) {
  return { user: userFile.parse({ gates }, configAt).gates, repo: repoFile.parse({ rungs: [], ...lander }, { file: ".lander.toml", key: "" }) };
}

const noAsks = parse({}, {}).repo;

function gates(table: Record<string, unknown>, repo: string, lander: Record<string, unknown>) {
  const parsed = parse(table, lander);
  return gatesOf(parsed.user, repo, parsed.repo);
}

const mode = fc.constantFrom<Mode>("ask", "auto");
const someGates: fc.Arbitrary<SomeGates> = fc.record({ merge: mode, promote_prod: mode, start_project: mode, post_review: mode, end_agent: mode }, { requiredKeys: [] });
const ask = fc.constant("ask");
const asks = fc.record({ merge: ask, promote_prod: ask, start_project: ask, post_review: ask, end_agent: ask }, { requiredKeys: [] });

const owners = ["crexi", "GClunies", "octocat"];
const names = ["data", "lander"];
/** A Repo as GitHub names it, or in lowercase, because a table matches the name in any case. */
const repo = fc
  .tuple(fc.constantFrom(...owners), fc.constantFrom(...names), fc.boolean())
  .map(([owner, name, lower]) => (lower ? `${owner}/${name}`.toLowerCase() : `${owner}/${name}`));

/** The [gates] table of config.toml: its own gates, a table for some owners, and a table for some Repos. */
const config = fc.record({
  each: someGates,
  owners: fc.dictionary(fc.constantFrom(...owners), someGates),
  repos: fc.dictionary(
    fc.tuple(fc.constantFrom(...owners), fc.constantFrom(...names)).map(([owner, name]) => `${owner}/${name}`),
    someGates,
  ),
});
type Config = { each: SomeGates; owners: Record<string, SomeGates>; repos: Record<string, SomeGates> };

function toml({ each, owners, repos }: Config): Record<string, unknown> {
  return { ...each, ...Object.fromEntries(Object.entries(owners).map(([owner, table]) => [`${owner}/*`, table])), ...repos };
}

/** The table of a record whose key is `key` in any case. */
function tableOf(tables: Record<string, SomeGates>, key: string): SomeGates | undefined {
  return Object.entries(tables).find(([name]) => name.toLowerCase() === key)?.[1];
}

test("with no table, each gate is ask", () => {
  expect(gatesOf(userFile.parse({}, configAt).gates, "crexi/data", noAsks)).toEqual(defaults);
});

test('with [gates."crexi/*"] merge = "ask" and no table for crexi/data, crexi/data gets merge = "ask" and each other gate from [gates]', () => {
  const { gates: user } = userFile.parse(Bun.TOML.parse('[gates]\npost_review = "auto"\n[gates."crexi/*"]\nmerge = "ask"\n'), configAt);
  expect(gatesOf(user, "crexi/data", noAsks)).toEqual({ merge: "ask", promote_prod: "ask", start_project: "ask", post_review: "auto", end_agent: "ask" });
});

test("a gate of a Repo with two GitHub repositories is ask when the tables of one of them give ask, and a Repo with no GitHub repository gets [gates] and its .lander.toml", () => {
  const { user, repo: none } = parse({ start_project: "auto", "crexi/*": { start_project: "ask" } }, {});
  expect(gateOf(user, { github: ["octocat/data", "crexi/data"], ...none }, "start_project")).toBe("ask");
  expect(gateOf(user, { github: ["octocat/data"], ...none }, "start_project")).toBe("auto");
  expect(gateOf(user, { github: [], ...none }, "start_project")).toBe("auto");
  expect(gateOf(user, { github: [], ...parse({}, { start_project: "ask" }).repo }, "start_project")).toBe("ask");
});

test("a gate names the file that sets it: none for the default, config.toml, or .lander.toml, and a Repo with two GitHub repositories gets the ask of a file over a default ask", () => {
  const { user, repo: none } = parse({ "crexi/*": { merge: "ask" }, "octocat/*": { merge: "auto" } }, {});
  const merge = (github: string[], lander: Record<string, unknown> = {}) => gateSettingOf(user, { github, ...parse({}, lander).repo }, "merge");
  expect(merge(["acme/data"])).toEqual({ mode: "ask", source: "default" });
  expect(merge(["octocat/data"])).toEqual({ mode: "auto", source: "config.toml" });
  expect(merge(["acme/data", "crexi/data"])).toEqual({ mode: "ask", source: "config.toml" });
  expect(merge(["octocat/data", "acme/data"])).toEqual({ mode: "ask", source: "default" });
  expect(merge(["octocat/data"], { merge: "ask" })).toEqual({ mode: "ask", source: ".lander.toml" });
  expect(gateSettingOf(user, { github: [] }, "merge")).toEqual(gateSettingOf(user, { github: [], ...none }, "merge"));
});

test("the same input gives the same result", () => {
  fc.assert(
    fc.property(config, repo, asks, (table, name, lander) => {
      const parsed = parse(toml(table), lander);
      const first = gatesOf(parsed.user, name, parsed.repo);
      expect(gatesOf(parsed.user, name, parsed.repo)).toEqual(first);
      expect(gates(toml(structuredClone(table)), name, structuredClone(lander))).toEqual(first);
    }),
  );
});

test("a more specific table wins, key by key, and a gate that no table sets has its default", () => {
  fc.assert(
    fc.property(config, repo, (table, name) => {
      const [owner = "", short = ""] = name.toLowerCase().split("/");
      const ownerTable = tableOf(table.owners, owner);
      const repoTable = tableOf(table.repos, `${owner}/${short}`);
      const result = gates(toml(table), name, {});
      for (const gate of gateNames) {
        expect(result[gate]).toBe(repoTable?.[gate] ?? ownerTable?.[gate] ?? table.each[gate] ?? defaults[gate]);
      }
    }),
  );
});

test("an ask in the .lander.toml of the Repo always gives ask", () => {
  fc.assert(
    fc.property(config, repo, asks, (table, name, lander) => {
      const result = gates(toml(table), name, lander);
      for (const gate of gateNames) if (lander[gate] === "ask") expect(result[gate]).toBe("ask");
    }),
  );
});
