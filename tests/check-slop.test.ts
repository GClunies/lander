import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = `${import.meta.dir}/../scripts/check-slop.ts`;

async function repo(base: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "lander-slop-"));
  const git = (...args: string[]) =>
    Bun.spawnSync(["git", "-c", "user.name=Lander", "-c", "user.email=lander@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root });
  const add = (files: Record<string, string>) => Promise.all(Object.entries(files).map(([path, text]) => Bun.write(join(root, path), text)));
  git("init", "-q");
  await add(base);
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return {
    root,
    git,
    add,
    check() {
      const run = Bun.spawnSync([process.execPath, script], { cwd: root });
      return { exitCode: run.exitCode, errors: run.stderr.toString() };
    },
  };
}

test("passes on changed code with no slop", async () => {
  const slop = await repo({});
  await slop.add({
    "src/core/read.ts": 'import { readFile } from "node:fs/promises";\nexport function read(path: string) {\n  return readFile(path, "utf8");\n}',
    "src/core/lines.ts": 'export const lines = (count: number) => "// line\\n".repeat(count);',
    "src/core/poll.ts": "export function poll(run: () => void) {\n  try {\n    run();\n  } catch {\n    // A repo with no remote has nothing to poll.\n  }\n}",
    "src/core/ports.ts": "export const ports = [1, 2] as const;",
    "spikes/probe.ts": "export const reply: any = {};",
    "tests/poll.test.ts": 'import { expect, test } from "bun:test";\n\ntest("polls", () => {\n  expect(1).toBe(1);\n});',
  });
  expect(slop.check()).toEqual({ exitCode: 0, errors: "" });
});

test.each([
  [
    "a function that only passes its parameters on",
    "src/core/read.ts",
    'import { readFile } from "node:fs/promises";\n\nexport function read(path: string) {\n  return readFile(path);\n}',
    "src/core/read.ts:3 forwarding-function:",
  ],
  [
    "an arrow function that only passes its parameters on",
    "src/core/read.ts",
    'import * as fs from "node:fs/promises";\nexport const read = async (path: string) => await fs.readFile(path);',
    "src/core/read.ts:2 forwarding-function:",
  ],
  ["an empty catch block", "src/core/poll.ts", "export function poll(run: () => void) {\n  try {\n    run();\n  } catch {}\n}", "src/core/poll.ts:4 swallowed-error:"],
  ["an empty catch callback", "src/core/poll.ts", "export function poll(run: () => Promise<void>) {\n  return run().catch(() => {});\n}", "src/core/poll.ts:2 swallowed-error:"],
  ["a test with no expect", "tests/poll.test.ts", 'import { test } from "bun:test";\n\ntest("polls", () => {\n  console.log("polled");\n});', "tests/poll.test.ts:3 assertion-free-test:"],
  [
    "a table test with no expect",
    "tests/poll.test.ts",
    'import { test } from "bun:test";\n\ntest.each([1, 2])("polls %p", (count) => {\n  console.log(count);\n});',
    "tests/poll.test.ts:3 assertion-free-test:",
  ],
  ["a chained type assertion", "src/core/port.ts", 'export const port = Number("1") as unknown as string;', "src/core/port.ts:1 chained-type-assertion:"],
  ["an explicit any", "src/core/row.ts", "export const row: any = {};", "src/core/row.ts:1 explicit-any:"],
  ["a function that returns unknown", "src/core/row.ts", "export function row(text: string): unknown {\n  return JSON.parse(text).row;\n}", "src/core/row.ts:1 unknown-return:"],
  [
    "a function that returns a promise of unknown",
    "src/core/row.ts",
    "export async function row(path: string): Promise<unknown> {\n  return (await Bun.file(path).json()).row;\n}",
    "src/core/row.ts:1 unknown-return:",
  ],
])("fails on %s", async (_, path, text, finding) => {
  const slop = await repo({});
  await slop.add({ [path]: text });
  const result = slop.check();
  expect(result.exitCode).toBe(1);
  expect(result.errors).toContain(finding);
});

test("checks a file that a commit after the merge base changed", async () => {
  const slop = await repo({});
  await slop.add({ "src/core/row.ts": "export const row: any = {};" });
  slop.git("add", "-A");
  slop.git("commit", "-q", "-m", "change");
  expect(slop.check().errors).toContain("src/core/row.ts:1 explicit-any:");
});

test("skips the files that did not change against origin/main", async () => {
  const slop = await repo({ "src/core/row.ts": "export const row: any = {};", "src/core/old.ts": "export const old: any = {};" });
  await rm(join(slop.root, "src/core/old.ts"));
  await slop.add({ "src/core/new.ts": "export const ok = 1;" });
  expect(slop.check()).toEqual({ exitCode: 0, errors: "" });
});
