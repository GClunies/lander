import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = `${import.meta.dir}/../scripts/check-architecture.ts`;

type Entry = { rule: string; key: string; reason?: string };

async function check(files: Record<string, string>, allowlist: Entry[] = []) {
  const root = await mkdtemp(join(tmpdir(), "lander-architecture-"));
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

test("passes when the allowlist holds the finding with a reason", async () => {
  const result = await check({ "src/core/long.ts": lines(501) }, [
    { rule: "ARCH-STRUCTURE-003", key: "src/core/long.ts", reason: "The table of rows is one list." },
  ]);
  expect(result).toMatchObject({ exitCode: 0, errors: "" });
  expect(result.output).toContain("1 known findings");
});

test("fails on an allowlist entry that matches no finding", async () => {
  const result = await check({ "src/core/short.ts": lines(1) }, [{ rule: "ARCH-STRUCTURE-003", key: "src/core/short.ts", reason: "It was long." }]);
  expect(result.exitCode).toBe(1);
  expect(result.errors).toContain("ARCH-STRUCTURE-003 src/core/short.ts: no finding matches this entry");
});

test.each([
  ["no reason", { rule: "ARCH-STRUCTURE-003", key: "src/core/long.ts" }],
  ["an empty reason", { rule: "ARCH-STRUCTURE-003", key: "src/core/long.ts", reason: " " }],
  ["an unknown rule", { rule: "ARCH-STRUCTURE-999", key: "src/core/long.ts", reason: "It is long." }],
])("fails on an allowlist entry with %s", async (_, entry) => {
  const result = await check({ "src/core/long.ts": lines(501) }, [entry]);
  expect(result.exitCode).toBe(1);
  expect(result.errors).toContain("scripts/architecture-allowlist.json must hold a list.");
});
