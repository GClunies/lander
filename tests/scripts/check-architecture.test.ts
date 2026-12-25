import { expect, test } from "bun:test";
import { join } from "node:path";
import { scratchFolder } from "../scratch.ts";

const script = `${import.meta.dir}/../../scripts/check-architecture.ts`;

type Entry = { rule: string; key: string; size?: Record<string, number>; reason?: string };

async function check(files: Record<string, string>, allowlist: Entry[] = []) {
  const root = scratchFolder("lander-architecture-");
  const all = { ...files, "scripts/architecture-allowlist.json": JSON.stringify(allowlist) };
  await Promise.all(Object.entries(all).map(([path, source]) => Bun.write(join(root, path), source)));
  const run = Bun.spawnSync([process.execPath, script], { cwd: root });
  return { exitCode: run.exitCode, output: run.stdout.toString(), errors: run.stderr.toString() };
}

const names = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}${i}`);
const functions = (exported: string[], hidden: string[]) =>
  [...exported.map((name) => `export function ${name}() {}`), ...hidden.map((name) => `function ${name}() {}`)].join("\n");
const lines = (count: number) => "// line\n".repeat(count);
const folder = (path: string, count: number) => Object.fromEntries(names(`${path}/file`, count).map((name) => [`${name}.ts`, ""]));

test("passes when the code has no finding", async () => {
  const shown = names("shown", 8);
  const result = await check({
    "src/core/issue.ts": 'import type { Project } from "./project.ts";\nexport type Issue = { project: Project };',
    "src/core/project.ts": 'import type { Issue } from "./issue.ts";\nexport type Project = { issues: Issue[] };',
    "src/core/deep.ts": functions(shown, names("hidden", 9)),
    "src/board/board.ts": `import { ${shown.join(", ")} } from "../core/deep.ts";`,
    "src/core/long.ts": lines(500),
    ...folder("src/wide", 15),
  });
  expect(result).toMatchObject({ exitCode: 0, errors: "" });
});

const shallow = functions(names("shown", 8), names("hidden", 8));

test.each([
  [
    "a circle of two files",
    { "src/core/a.ts": 'import { b } from "./b.ts";\nexport const a = () => b;', "src/core/b.ts": 'import { a } from "./a.ts";\nexport const b = () => a;' },
    "ARCH-STRUCTURE-001 src/core/a.ts, src/core/b.ts:",
  ],
  [
    "a circle of two folders",
    { "src/core/x/a.ts": 'import "../y/b.ts";', "src/core/y/b.ts": "", "src/core/y/c.ts": 'import "../x/d.ts";', "src/core/x/d.ts": "" },
    "ARCH-STRUCTURE-001 src/core/x, src/core/y:",
  ],
  [
    "a folder that shows as many functions as it hides",
    { "src/core/shallow.ts": shallow, "src/board/board.ts": `import { ${names("shown", 8).join(", ")} } from "../core/shallow.ts";` },
    "ARCH-STRUCTURE-002 src/core:",
  ],
  [
    "a namespace import of a shallow folder",
    { "src/core/shallow.ts": shallow, "src/board/board.ts": 'import * as core from "../core/shallow.ts";\nexport { core };' },
    "ARCH-STRUCTURE-002 src/core:",
  ],
  ["a long file", { "src/core/long.ts": lines(501) }, "ARCH-STRUCTURE-003 src/core/long.ts:"],
  ["a wide folder", folder("src/wide", 16), "ARCH-STRUCTURE-004 src/wide:"],
])("fails on %s", async (_, files, finding) => {
  const result = await check(files);
  expect(result.exitCode).toBe(1);
  expect(result.errors).toContain(finding);
});

const shallowImport = (count: number) => `import { ${names("shown", count).join(", ")} } from "../core/shallow.ts";`;

test.each([
  ["a long file with its size", { "src/core/long.ts": lines(501) }, { rule: "ARCH-STRUCTURE-003", key: "src/core/long.ts", size: { lines: 501 } }],
  [
    "a shallow folder with the fields of its size in another order",
    { "src/core/shallow.ts": shallow, "src/board/board.ts": shallowImport(8) },
    { rule: "ARCH-STRUCTURE-002", key: "src/core", size: { hidden: 8, shown: 8 } },
  ],
])("passes when the allowlist holds %s and a reason", async (_, files, entry) => {
  const result = await check(files, [{ ...entry, reason: "The table of rows is one list." }]);
  expect(result).toMatchObject({ exitCode: 0, errors: "" });
  expect(result.output).toContain("1 known findings");
});

test.each([
  [
    "a long file",
    { "src/core/long.ts": lines(502) },
    { rule: "ARCH-STRUCTURE-003", key: "src/core/long.ts", size: { lines: 501 } },
    'ARCH-STRUCTURE-003 src/core/long.ts: the finding got worse. The file has 502 lines. Its entry of scripts/architecture-allowlist.json has size {"lines":501}.',
  ],
  [
    "a shallow folder",
    { "src/core/shallow.ts": functions(names("shown", 9), names("hidden", 8)), "src/board/board.ts": shallowImport(9) },
    { rule: "ARCH-STRUCTURE-002", key: "src/core", size: { shown: 8, hidden: 8 } },
    'ARCH-STRUCTURE-002 src/core: the finding got worse. The folder shows 9 functions to code outside it, and hides 8. Its entry of scripts/architecture-allowlist.json has size {"shown":8,"hidden":8}.',
  ],
  [
    "a wide folder",
    folder("src/wide", 17),
    { rule: "ARCH-STRUCTURE-004", key: "src/wide", size: { entries: 16 } },
    'ARCH-STRUCTURE-004 src/wide: the finding got worse. The folder holds 17 source files and folders. Its entry of scripts/architecture-allowlist.json has size {"entries":16}.',
  ],
])("fails when %s gets worse than the size of its entry", async (_, files, entry, problem) => {
  const result = await check(files, [{ ...entry, reason: "It is one list." }]);
  expect(result.exitCode).toBe(1);
  expect(result.errors).toContain(problem);
});

test.each([
  [
    "a long file that gets shorter",
    { "src/core/long.ts": lines(501) },
    { rule: "ARCH-STRUCTURE-003", key: "src/core/long.ts", size: { lines: 502 } },
    'ARCH-STRUCTURE-003 src/core/long.ts: the finding changed to size {"lines":501}. Write this size in its entry of scripts/architecture-allowlist.json.',
  ],
  [
    "a shallow folder with the same grade",
    { "src/core/shallow.ts": shallow, "src/board/board.ts": shallowImport(8) },
    { rule: "ARCH-STRUCTURE-002", key: "src/core", size: { shown: 9, hidden: 9 } },
    'ARCH-STRUCTURE-002 src/core: the finding changed to size {"shown":8,"hidden":8}. Write this size in its entry of scripts/architecture-allowlist.json.',
  ],
])("fails and gives the new size for %s", async (_, files, entry, problem) => {
  const result = await check(files, [{ ...entry, reason: "It is one list." }]);
  expect(result.exitCode).toBe(1);
  expect(result.errors).toContain(problem);
});

test("fails on an allowlist entry that matches no finding", async () => {
  const result = await check({ "src/core/short.ts": lines(1) }, [
    { rule: "ARCH-STRUCTURE-003", key: "src/core/short.ts", size: { lines: 501 }, reason: "It was long." },
  ]);
  expect(result.exitCode).toBe(1);
  expect(result.errors).toContain("ARCH-STRUCTURE-003 src/core/short.ts: no finding matches this entry");
});

test.each([
  ["no reason", { rule: "ARCH-STRUCTURE-003", key: "src/core/long.ts", size: { lines: 501 } }],
  ["an empty reason", { rule: "ARCH-STRUCTURE-003", key: "src/core/long.ts", size: { lines: 501 }, reason: " " }],
  ["an unknown rule", { rule: "ARCH-STRUCTURE-999", key: "src/core/long.ts", size: { lines: 501 }, reason: "It is long." }],
  ["no size for a rule with a size", { rule: "ARCH-STRUCTURE-003", key: "src/core/long.ts", reason: "It is long." }],
  ["a wrong size field", { rule: "ARCH-STRUCTURE-003", key: "src/core/long.ts", size: { entries: 501 }, reason: "It is long." }],
  ["an extra size field", { rule: "ARCH-STRUCTURE-003", key: "src/core/long.ts", size: { lines: 501, words: 3 }, reason: "It is long." }],
  ["a size that is not a whole number", { rule: "ARCH-STRUCTURE-003", key: "src/core/long.ts", size: { lines: 500.5 }, reason: "It is long." }],
  ["a size for a circle", { rule: "ARCH-STRUCTURE-001", key: "src/core/a.ts, src/core/b.ts", size: {}, reason: "It is old." }],
])("fails on an allowlist entry with %s", async (_, entry) => {
  const result = await check({ "src/core/long.ts": lines(501) }, [entry]);
  expect(result.exitCode).toBe(1);
  expect(result.errors).toContain("scripts/architecture-allowlist.json must hold a list.");
});
