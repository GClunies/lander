import { expect, test } from "bun:test";
import { join } from "node:path";
import { scratchFolder } from "../scratch.ts";

const script = `${import.meta.dir}/../../scripts/check-terminology.ts`;
const glossary = [
  "# Glossary",
  "",
  "| Word | Meaning |",
  "|---|---|",
  "| agent | One agent in one Rex tab. A crew is not an agent. |",
  "",
  "## Words to avoid",
  "",
  "| Avoid | Write |",
  "|---|---|",
  "| crew | agent |",
  "",
].join("\n");

async function check(files: Record<string, string>) {
  const root = scratchFolder("lander-terminology-");
  const all = { "GLOSSARY.md": glossary, ...files };
  await Promise.all(Object.entries(all).map(([path, text]) => Bun.write(join(root, path), text)));
  const run = Bun.spawnSync([process.execPath, script], { cwd: root });
  return { exitCode: run.exitCode, errors: run.stderr.toString() };
}

test("passes when code and docs use the words of the glossary, outside the historical records, the tests of old migrations, and the marked lines", async () => {
  const result = await check({
    "src/core/agent.ts": "export const screwdriver = 1;\nexport const agentCount = 2;",
    "docs/product-intent/board.md": "# Board\n\nAn agent runs in one tab.",
    "README.md": "Lander starts an agent.",
    "docs/harness.md": "Run `tool --headless --crew`. It gave `crew error`.\n\n```sh\ntool crew\n```\n\nAn agent ran.",
    "src/harness/tool/adapter.ts": 'export const args = ["--crew"];',
    "src/harness/tool/event.ts": "export const event = { crew: 1 }; // terminology: keep, the field of the event of the tool",
    "docs/audits/audit-1.md": "A crew ran.",
    "docs/proof.md": "A crew ran.",
    "tests/core/database/old-migration.test.ts": 'db.run("INSERT INTO crew (id) VALUES (1)");',
  });
  expect(result).toEqual({ exitCode: 0, errors: "" });
});

test.each([
  ["a word in a comment", "src/core/agent.ts", "// The crew runs here.", 'src/core/agent.ts:1: "crew" is a word to avoid in GLOSSARY.md. Write agent.'],
  ["a word in an identifier", "src/board/board.tsx", "export const startCrew = 1;", 'src/board/board.tsx:1: "crew"'],
  ["a word in a constant name", "scripts/build.ts", "const CREW_LIMIT = 1;", 'scripts/build.ts:1: "crew"'],
  ["a plural", "docs/architecture-intent/board.md", "# Board\n\nTwo crews run.", 'docs/architecture-intent/board.md:3: "crews"'],
  ["a word in a doc at the root", "AGENTS.md", "Start a Crew.", 'AGENTS.md:1: "crew"'],
  ["a word in a test", "tests/board.test.ts", 'const name = "starts a crew";', 'tests/board.test.ts:1: "crew"'],
  ["a word in a skill", "skills/lander/SKILL.md", "# Lander\n\nStart a crew.", 'skills/lander/SKILL.md:3: "crew"'],
  ["a word on the line after a marked line", "src/harness/tool/event.ts", "// terminology: keep, the field of the tool\nconst crew = 1;", 'src/harness/tool/event.ts:2: "crew"'],
])("fails on %s", async (_, path, text, hit) => {
  const result = await check({ [path]: text });
  expect(result.exitCode).toBe(1);
  expect(result.errors).toContain(hit);
});

test("fails when the glossary has no words to avoid", async () => {
  const result = await check({ "GLOSSARY.md": "# Glossary\n\n| Word | Meaning |\n|---|---|\n| agent | One agent. |\n" });
  expect(result.exitCode).toBe(1);
  expect(result.errors).toContain('GLOSSARY.md has no table of words under "## Words to avoid".');
});
