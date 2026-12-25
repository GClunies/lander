import { basename, dirname, join } from "node:path";
import type { EcmaScriptModule } from "oxc-parser";
import { readSources, topLevelFunctions, type Source } from "./sources.ts";

const mostShown = 7;
const mostLines = 500;
const mostEntries = 15;
const allowlist = "scripts/architecture-allowlist.json";

type Size = Readonly<Record<string, number>>;

// The keys of weights name the fields of the size of a finding of the rule.
// The grade of a size adds each field times its weight, and a higher grade is worse.
const rules = {
  "ARCH-STRUCTURE-001": {
    statement: "Two files or folders in one folder never import each other in a circle, except through type imports.",
    weights: {},
  },
  "ARCH-STRUCTURE-002": {
    statement: `A folder that shows more than ${mostShown} functions to code outside it hides more functions than it shows.`,
    weights: { shown: 1, hidden: -1 },
  },
  "ARCH-STRUCTURE-003": { statement: `A source file has at most ${mostLines} lines.`, weights: { lines: 1 } },
  "ARCH-STRUCTURE-004": { statement: `A folder holds at most ${mostEntries} source files and folders.`, weights: { entries: 1 } },
} satisfies Record<string, { statement: string; weights: Size }>;

type RuleId = keyof typeof rules;
type Finding = { rule: RuleId; key: string; message: string; size: Size };
type KnownFinding = { rule: RuleId; key: string; size?: Size; reason: string };

function grade<Field extends string>(weights: Readonly<Record<Field, number>>, size: Readonly<Record<Field, number>>): number {
  let sum = 0;
  for (const field in weights) sum += weights[field] * size[field];
  return sum;
}

function foldersOf(path: string): string[] {
  const folders: string[] = [];
  for (let folder = dirname(path); folder !== "."; folder = dirname(folder)) folders.push(folder);
  return folders;
}

function siblings(a: string, b: string): [string, string] {
  const left = a.split("/");
  const right = b.split("/");
  let depth = 0;
  while (left[depth] === right[depth]) depth += 1;
  return [left.slice(0, depth + 1).join("/"), right.slice(0, depth + 1).join("/")];
}

function reach(edges: Map<string, Set<string>>, start: string): Set<string> {
  const seen = new Set<string>();
  const todo = [start];
  for (let node = todo.pop(); node !== undefined; node = todo.pop()) {
    for (const next of edges.get(node) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      todo.push(next);
    }
  }
  return seen;
}

function moduleCycles(sources: Source[]): Finding[] {
  const files = new Set(sources.map((source) => source.file));
  const edges = new Map<string, Set<string>>();
  for (const { file, target, typeOnly } of sources.flatMap((source) => source.imports)) {
    if (typeOnly || target === undefined || target === file || !files.has(target)) continue;
    const [from, to] = siblings(file, target);
    edges.set(from, (edges.get(from) ?? new Set<string>()).add(to));
  }
  const reachable = new Map([...edges.keys()].map((node) => [node, reach(edges, node)]));
  const circles = new Set<string>();
  for (const [node, seen] of reachable) {
    if (seen.has(node)) circles.add([...seen].filter((other) => reachable.get(other)?.has(node)).sort().join(", "));
  }
  return [...circles].map((key): Finding => ({ rule: "ARCH-STRUCTURE-001", key, message: "These modules import each other in a circle.", size: {} }));
}

function localExports(module: EcmaScriptModule): Map<string, string> {
  return new Map(
    module.staticExports.flatMap(({ entries }) =>
      entries.flatMap(({ moduleRequest, exportName, localName }): [string, string][] =>
        moduleRequest === null && exportName.name !== null && localName.name !== null ? [[exportName.name, localName.name]] : [],
      ),
    ),
  );
}

function shallowModules(sources: Source[]): Finding[] {
  const files = new Map(sources.map((source) => [source.file, { functions: new Set(topLevelFunctions(source.program).map(({ name }) => name)), exports: localExports(source.module) }]));
  const total = new Map<string, number>();
  for (const [file, { functions }] of files) {
    for (const folder of foldersOf(file)) total.set(folder, (total.get(folder) ?? 0) + functions.size);
  }
  const shown = new Map<string, Set<string>>();
  for (const { file, target, typeOnly, names } of sources.flatMap((source) => source.imports)) {
    if (target === undefined || typeOnly) continue;
    const used = files.get(target);
    if (used === undefined) continue;
    const functions = (names === "all" ? [...used.exports.keys()] : names).flatMap((name) => {
      const local = used.exports.get(name);
      return local !== undefined && used.functions.has(local) ? [`${target}#${local}`] : [];
    });
    for (const folder of foldersOf(target)) {
      if (file.startsWith(`${folder}/`)) break;
      shown.set(folder, new Set([...(shown.get(folder) ?? []), ...functions]));
    }
  }
  return [...shown].flatMap(([folder, functions]): Finding[] => {
    const hidden = (total.get(folder) ?? 0) - functions.size;
    if (functions.size <= mostShown || hidden > functions.size) return [];
    return [{ rule: "ARCH-STRUCTURE-002", key: folder, message: `The folder shows ${functions.size} functions to code outside it, and hides ${hidden}.`, size: { shown: functions.size, hidden } }];
  });
}

function longFiles(sources: Source[]): Finding[] {
  return sources.flatMap(({ file, text }): Finding[] => {
    const lines = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
    return lines > mostLines ? [{ rule: "ARCH-STRUCTURE-003", key: file, message: `The file has ${lines} lines.`, size: { lines } }] : [];
  });
}

function wideFolders(sources: Source[]): Finding[] {
  const entries = new Map<string, Set<string>>();
  for (const { file } of sources) {
    for (const path of [file, ...foldersOf(file)]) entries.set(dirname(path), (entries.get(dirname(path)) ?? new Set<string>()).add(basename(path)));
  }
  return [...entries].flatMap(([folder, names]): Finding[] =>
    names.size > mostEntries ? [{ rule: "ARCH-STRUCTURE-004", key: folder, message: `The folder holds ${names.size} source files and folders.`, size: { entries: names.size } }] : [],
  );
}

function isRule(id: string): id is RuleId {
  return Object.hasOwn(rules, id);
}

function isCount(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function hasSize(entry: object, fields: string[]): boolean {
  if (!("size" in entry)) return fields.length === 0;
  const { size } = entry;
  if (fields.length === 0 || typeof size !== "object" || size === null) return false;
  const counts = Object.entries(size);
  return counts.length === fields.length && counts.every(([field, count]) => fields.includes(field) && isCount(count));
}

function isKnownFinding(entry: unknown): entry is KnownFinding {
  return (
    typeof entry === "object" &&
    entry !== null &&
    "rule" in entry &&
    typeof entry.rule === "string" &&
    isRule(entry.rule) &&
    "key" in entry &&
    typeof entry.key === "string" &&
    "reason" in entry &&
    typeof entry.reason === "string" &&
    entry.reason.trim() !== "" &&
    hasSize(entry, Object.keys(rules[entry.rule].weights))
  );
}

async function readAllowlist(path: string): Promise<KnownFinding[]> {
  const entries: unknown = await Bun.file(path).json();
  if (Array.isArray(entries) && entries.every(isKnownFinding)) return entries;
  const list = new Intl.ListFormat("en");
  const sizes = Object.entries(rules).flatMap(([rule, { weights }]) => {
    const fields = Object.keys(weights);
    return fields.length > 0 ? [`${list.format(fields)} for ${rule}`] : [];
  });
  console.error(
    `${allowlist} must hold a list. Each entry needs a rule ID from docs/architecture-intent/structure.md, a key, and a reason. An entry of a rule with a size also needs a size, with a whole number for each field of its rule: ${list.format(sizes)}. An entry of another rule has no size.`,
  );
  process.exit(1);
}

function sizeProblems({ rule, key, message, size }: Finding, { size: listed = {} }: KnownFinding): string[] {
  const { statement, weights } = rules[rule];
  if (Object.entries(size).every(([field, count]) => listed[field] === count)) return [];
  if (grade(weights, size) > grade(weights, listed)) {
    return [`${rule} ${key}: the finding got worse. ${message} Its entry of ${allowlist} has size ${JSON.stringify(listed)}. ${statement}`];
  }
  return [`${rule} ${key}: the finding changed to size ${JSON.stringify(size)}. Write this size in its entry of ${allowlist}.`];
}

const root = process.cwd();
const sources = await readSources(root);
const findings = [...moduleCycles(sources), ...shallowModules(sources), ...longFiles(sources), ...wideFolders(sources)];
const known = await readAllowlist(join(root, allowlist));
const matches = (finding: Finding, entry: KnownFinding) => finding.rule === entry.rule && finding.key === entry.key;
const problems = [
  ...findings.flatMap((finding) => {
    const entry = known.find((candidate) => matches(finding, candidate));
    return entry === undefined ? [`${finding.rule} ${finding.key}: ${finding.message} ${rules[finding.rule].statement}`] : sizeProblems(finding, entry);
  }),
  ...known.filter((entry) => !findings.some((finding) => matches(finding, entry))).map(({ rule, key }) => `${rule} ${key}: no finding matches this entry of ${allowlist}. Remove the entry.`),
];

if (problems.length > 0) {
  console.error([...problems, `Fix each new finding and each finding that got worse, or write it in ${allowlist} with its size and a reason.`].join("\n"));
  process.exit(1);
}
console.log(`Checked ${sources.length} files. ${known.length} known findings, and no new findings.`);
