import { expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratchFolder } from "./scratch.ts";

const helper = join(import.meta.dir, "scratch.ts");
const preload = join(import.meta.dir, "scratch-root.ts");
const oxlint = join(import.meta.dir, "..", "node_modules", ".bin", "oxlint");
const config = join(import.meta.dir, "..", ".oxlintrc.json");

/** Runs `bun test` with the flags on a test file with the text, and gives its exit code and its output. */
function runTests(text: string, ...flags: string[]) {
  const file = join(scratchFolder("lander-fixture-"), "fixture.test.ts");
  writeFileSync(file, text);
  const run = Bun.spawnSync([process.execPath, "test", ...flags, file], { env: { ...process.env } });
  return { exitCode: run.exitCode, output: run.stdout.toString() + run.stderr.toString() };
}

test("a scratch folder is gone when its test ends, also when the test fails", () => {
  const { exitCode, output } = runTests(`import { test } from "bun:test";
import { scratchFolder } from ${JSON.stringify(helper)};
test("passes", () => console.log("folder " + scratchFolder("lander-passes-")));
test("fails", () => {
  console.log("folder " + scratchFolder("lander-fails-"));
  throw new Error("The test fails.");
});
`);
  expect(exitCode).toBe(1);
  const folders = Array.from(output.matchAll(/^folder (.+)$/gm), (match) => match[1] ?? "");
  expect(folders).toHaveLength(2);
  expect(folders.filter((folder) => existsSync(folder))).toEqual([]);
});

test("the files of a test and of its processes go when the test ends, and a run fails on each file that is left in its temp root", () => {
  const { exitCode, output } = runTests(
    `import { test } from "bun:test";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
console.log("root " + tmpdir());
writeFileSync(join(tmpdir(), "of-the-file"), "");
test("writes a file, and starts a process that writes a file", () => {
  writeFileSync(join(tmpdir(), "of-the-test"), "");
  Bun.spawnSync(["sh", "-c", 'touch "$TMPDIR/of-the-process"'], { env: { ...process.env } });
});
`,
    "--preload",
    preload,
  );
  const root = /^root (.+)$/m.exec(output)?.[1] ?? "";
  expect(exitCode).toBe(1);
  expect(output).toContain(`The run left files in its temp root ${root}: of-the-file\n`);
  expect(existsSync(root)).toBe(false);
});

test("the lint fails for an import of mkdtemp outside tests/scratch.ts", () => {
  const file = join(scratchFolder("lander-lint-"), "folder.ts");
  writeFileSync(file, 'import * as fs from "node:fs";\nimport { mkdtemp } from "node:fs/promises";\nexport const folders = () => [fs.mkdtempSync("a-"), mkdtemp("b-")];\n');
  const lint = (path: string) => Bun.spawnSync([oxlint, "--config", config, "--format", "default", "--deny-warnings", path]);
  const outside = lint(file);
  expect(outside.exitCode).toBe(1);
  expect(outside.stdout.toString().match(/no-restricted-imports/g)).toHaveLength(2);
  expect(outside.stdout.toString()).toContain("scratchFolder of tests/scratch.ts");
  expect(lint(helper).exitCode).toBe(0);
});
