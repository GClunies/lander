import { basename, dirname, join } from "node:path";
import type { EcmaScriptModule, Program } from "oxc-parser";
import { readSources, type Source } from "./sources.ts";

const mostShown = 7;
const mostLines = 500;
const mostEntries = 15;
const allowlist = "scripts/architecture-allowlist.json";

const rules = {
  "ARCH-STRUCTURE-001": "Two files or folders in one folder never import each other in a circle, except through type imports.",
  "ARCH-STRUCTURE-002": `A folder that shows more than ${mostShown} functions to code outside it hides more functions than it shows.`,
  "ARCH-STRUCTURE-003": `A source file has at most ${mostLines} lines.`,
  "ARCH-STRUCTURE-004": `A folder holds at most ${mostEntries} source files and folders.`,
};

type RuleId = keyof typeof rules;
type Finding = { rule: RuleId; key: string; message: string };
type KnownFinding = { rule: RuleId; key: string; reason: string };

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
  return [...circles].map((key): Finding => ({ rule: "ARCH-STRUCTURE-001", key, message: "These modules import each other in a circle." }));
}

function topLevelFunctions(program: Program): Set<string> {
  const names = new Set<string>();
  for (const statement of program.body) {
    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (declaration?.type === "FunctionDeclaration" && declaration.id !== null) names.add(declaration.id.name);
    if (declaration?.type !== "VariableDeclaration") continue;
    for (const { id, init } of declaration.declarations) {
      if (id.type === "Identifier" && (init?.type === "ArrowFunctionExpression" || init?.type === "FunctionExpression")) names.add(id.name);
    }
  }
  return names;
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
  const files = new Map(sources.map((source) => [source.file, { functions: topLevelFunctions(source.program), exports: localExports(source.module) }]));
  const total = new Map<string, number>();
  for (const [file, { functions }] of files) {
    for (const folder of foldersOf(file)) total.set(folder, (total.get(folder) ?? 0) + functions.size);
  }
  const shown = new Map<string, Set<string>>();
  for (const { file, target, typeOnly, names } of sources.flatMap((source) => source.imports)) {
    const used = target === undefined ? undefined : files.get(target);
    if (target === undefined || used === undefined || typeOnly) continue;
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
    return [{ rule: "ARCH-STRUCTURE-002", key: folder, message: `The folder shows ${functions.size} functions to code outside it, and hides ${hidden}.` }];
  });
}

function longFiles(sources: Source[]): Finding[] {
  return sources.flatMap(({ file, text }): Finding[] => {
    const lines = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
    return lines > mostLines ? [{ rule: "ARCH-STRUCTURE-003", key: file, message: `The file has ${lines} lines.` }] : [];
  });
}

function wideFolders(sources: Source[]): Finding[] {
  const entries = new Map<string, Set<string>>();
  for (const { file } of sources) {
    for (const path of [file, ...foldersOf(file)]) entries.set(dirname(path), (entries.get(dirname(path)) ?? new Set<string>()).add(basename(path)));
  }
  return [...entries].flatMap(([folder, names]): Finding[] =>
    names.size > mostEntries ? [{ rule: "ARCH-STRUCTURE-004", key: folder, message: `The folder holds ${names.size} source files and folders.` }] : [],
  );
}

function isKnownFinding(entry: unknown): entry is KnownFinding {
  return (
    typeof entry === "object" &&
    entry !== null &&
    "rule" in entry &&
    typeof entry.rule === "string" &&
    Object.hasOwn(rules, entry.rule) &&
    "key" in entry &&
    typeof entry.key === "string" &&
    "reason" in entry &&
    typeof entry.reason === "string" &&
    entry.reason.trim() !== ""
  );
}

async function readAllowlist(path: string): Promise<KnownFinding[]> {
  const entries: unknown = await Bun.file(path).json();
  if (Array.isArray(entries) && entries.every(isKnownFinding)) return entries;
  console.error(`${allowlist} must hold a list. Each entry needs a rule ID from docs/architecture-intent/structure.md, a key, and a reason.`);
  process.exit(1);
}

const root = process.cwd();
const sources = await readSources(root);
const findings = [...moduleCycles(sources), ...shallowModules(sources), ...longFiles(sources), ...wideFolders(sources)];
const known = await readAllowlist(join(root, allowlist));
const matches = (finding: Finding, entry: KnownFinding) => finding.rule === entry.rule && finding.key === entry.key;
const problems = [
  ...findings.filter((finding) => !known.some((entry) => matches(finding, entry))).map(({ rule, key, message }) => `${rule} ${key}: ${message} ${rules[rule]}`),
  ...known.filter((entry) => !findings.some((finding) => matches(finding, entry))).map(({ rule, key }) => `${rule} ${key}: no finding matches this entry of ${allowlist}. Remove the entry.`),
];

if (problems.length > 0) {
  console.error([...problems, `Fix each new finding, or add it to ${allowlist} with a reason.`].join("\n"));
  process.exit(1);
}
console.log(`Checked ${sources.length} files. ${known.length} known findings, and no new findings.`);
