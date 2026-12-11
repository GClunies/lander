import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = `${import.meta.dir}/../scripts/check-boundaries.ts`;

async function check(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "lander-boundaries-"));
  await Promise.all(Object.entries(files).map(([path, source]) => Bun.write(join(root, path), source)));
  const run = Bun.spawnSync([process.execPath, script], { cwd: root });
  return { exitCode: run.exitCode, errors: run.stderr.toString() };
}

test("passes when each import follows the rules", async () => {
  const result = await check({
    "src/core/model.ts": "export const model = 1;",
    "src/harness/claude/adapter.ts": 'import { query } from "@anthropic-ai/claude-agent-sdk";\nexport { query };',
    "src/board/board.tsx": 'import { render } from "@opentui/solid";\nimport { createSignal } from "solid-js";\nimport { model } from "../core/model.ts";\nexport { createSignal, model, render };',
    "src/harness/registry.ts": 'import "./claude/adapter.ts";',
    "src/harness/claude/model.ts": 'export const model = "us.anthropic.claude-sonnet-5";',
    "src/cli/main.ts": 'import "../board/board.tsx";\nimport "../harness/registry.ts";',
    "tests/claude.test.ts": 'import "../src/harness/claude/adapter.ts";',
    "tests/board.test.ts": 'import "../src/board/board.tsx";',
  });
  expect(result).toEqual({ exitCode: 0, errors: "" });
});

test.each([
  ["a package of a harness outside its adapter", "src/board/chat.ts", 'import { query } from "@anthropic-ai/claude-agent-sdk";', "ARCH-BOUNDARIES-001"],
  ["a type from a file of a harness package", "src/core/model.ts", 'import type { Options } from "@anthropic-ai/claude-agent-sdk/sdk.mjs";', "ARCH-BOUNDARIES-001"],
  ["the package of another harness in an adapter", "src/harness/claude/adapter.ts", 'import { Codex } from "@openai/codex-sdk";', "ARCH-BOUNDARIES-001"],
  ["a dynamic import of a harness package", "src/telemetry/poll.ts", 'const sdk = await import("openai");', "ARCH-BOUNDARIES-001"],
  ["a re-export of a harness package", "src/harness/contract.ts", 'export * from "@agentclientprotocol/claude-agent-acp";', "ARCH-BOUNDARIES-001"],
  [
    "an import and two re-exports of a harness package",
    "src/board/chat.ts",
    'import { query } from "@anthropic-ai/claude-agent-sdk";\nexport { query };\nexport { tool, type Options } from "@anthropic-ai/claude-agent-sdk";',
    "ARCH-BOUNDARIES-001",
  ],
  ["a file of a harness outside the repo", "src/harness/claude/adapter.ts", 'import "../../../../flywheel/src/acp.ts";', "ARCH-BOUNDARIES-001"],
  ["a file of an adapter outside src/harness", "src/cli/main.ts", 'import "../harness/claude/adapter.ts";', "ARCH-BOUNDARIES-001"],
  ["a file of an adapter in another adapter", "src/harness/openai/adapter.ts", 'import "../claude/adapter.ts";', "ARCH-BOUNDARIES-001"],
  ["Solid outside the board", "src/core/model.ts", 'import { createSignal } from "solid-js";', "ARCH-BOARD-001"],
  ["OpenTUI Solid outside the board", "src/cli/main.ts", 'import { render } from "@opentui/solid";', "ARCH-BOARD-001"],
  ["a higher layer from a lower layer", "src/core/model.ts", 'import "../board/board.tsx";', "ARCH-BOUNDARIES-003"],
  ["a type from a higher layer", "src/telemetry/poll.ts", 'import type { Board } from "../board/board.tsx";', "ARCH-BOUNDARIES-003"],
  ["a re-export of two names from a higher layer", "src/core/model.ts", 'export { board, type Board } from "../board/board.tsx";', "ARCH-BOUNDARIES-003"],
])("fails on %s, with one line", async (_, path, source, ruleId) => {
  const result = await check({ "src/board/board.tsx": "export type Board = 1;", [path]: source });
  expect(result.exitCode).toBe(1);
  expect(result.errors.trimEnd().split("\n")).toEqual([expect.stringMatching(new RegExp(`^${ruleId} ${path} imports `))]);
});

test.each([
  ["a write to the settings of a harness", "src/harness/claude/adapter.ts", 'await Bun.write(`${Bun.env.HOME}/.claude/settings.json`, "{}");'],
  ["a path in the state folder of a harness", "src/harness/flywheel/adapter.ts", 'const store = join(folder, ".flywheel", "flywheel.sqlite");'],
  ["the variable that moves a configuration folder", "src/harness/openai/adapter.ts", "const home = Bun.env.CODEX_HOME;"],
])("fails on %s, with one line", async (_, path, source) => {
  const result = await check({ [path]: source });
  expect(result.exitCode).toBe(1);
  expect(result.errors.trimEnd().split("\n")).toEqual([expect.stringMatching(new RegExp(`^ARCH-BOUNDARIES-004 ${path} names `))]);
});

test("an adapter names its own configuration folder only in the repair command of a shared skill folder", async () => {
  const repair = 'export const setup = { home: { reads: false, repair: ({ name }) => `ln -s ~/.agents/skills/${name} "\\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/"` } };';
  expect(await check({ "src/harness/claude/index.ts": repair })).toEqual({ exitCode: 0, errors: "" });
  for (const path of ["src/harness/flywheel/index.ts", "src/board/setup.ts"]) {
    const result = await check({ [path]: repair });
    expect(result.exitCode).toBe(1);
    expect(result.errors.trimEnd().split("\n")[0]).toStartWith(`ARCH-BOUNDARIES-004 ${path} names `);
  }
  const outside = await check({ "src/harness/claude/index.ts": 'const folder = "~/.claude/skills";\nexport const setup = { repair: () => folder };' });
  expect(outside.exitCode).toBe(1);
});

test("an adapter names its own configuration folder in the check command of a shared skill folder", async () => {
  const through = 'export const setup = { home: { reads: "through", check: "ls -ld ~/.claude/skills", repair: "ln -s ~/.agents/skills ~/.claude/skills" } };';
  expect(await check({ "src/harness/claude/index.ts": through })).toEqual({ exitCode: 0, errors: "" });
  expect((await check({ "src/harness/openai/index.ts": through })).exitCode).toBe(1);
});
