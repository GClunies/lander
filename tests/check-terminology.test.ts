import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = `${import.meta.dir}/../scripts/check-terminology.ts`;
const glossary = [
  "# Glossary",
  "",
  "| Word | Meaning |",
  "|---|---|",
  "| mission | One agent in one Rex tab. A crew is not a mission. |",
  "",
  "## Words to avoid",
  "",
  "| Avoid | Write |",
  "|---|---|",
  "| crew | mission |",
  "",
].join("\n");

async function check(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "lander-terminology-"));
  const all = { "GLOSSARY.md": glossary, ...files };
  await Promise.all(Object.entries(all).map(([path, text]) => Bun.write(join(root, path), text)));
  const run = Bun.spawnSync([process.execPath, script], { cwd: root });
  return { exitCode: run.exitCode, errors: run.stderr.toString() };
}

test("passes when code and docs use the words of the glossary", async () => {
  const result = await check({
    "src/core/mission.ts": "export const screwdriver = 1;\nexport const missionCount = 2;",
    "docs/product-intent/board.md": "# Board\n\nA mission runs in one tab.",
    "README.md": "Lander starts a mission.",
    "docs/harness.md": "Run `tool --headless --crew`. It gave `crew error`.\n\n```sh\ntool crew\n```\n\nA mission ran.",
    "src/harness/tool/adapter.ts": 'export const args = ["--crew"];',
  });
  expect(result).toEqual({ exitCode: 0, errors: "" });
});

test.each([
  ["a word in a comment", "src/core/mission.ts", "// The crew runs here.", 'src/core/mission.ts:1: "crew" is a word to avoid in GLOSSARY.md. Write mission.'],
  ["a word in an identifier", "src/board/board.tsx", "export const startCrew = 1;", 'src/board/board.tsx:1: "crew"'],
  ["a word in a constant name", "scripts/build.ts", "const CREW_LIMIT = 1;", 'scripts/build.ts:1: "crew"'],
  ["a plural", "docs/architecture-intent/board.md", "# Board\n\nTwo crews run.", 'docs/architecture-intent/board.md:3: "crews"'],
  ["a word in a doc at the root", "AGENTS.md", "Start a Crew.", 'AGENTS.md:1: "crew"'],
  ["a word in a test", "tests/board.test.ts", 'const name = "starts a crew";', 'tests/board.test.ts:1: "crew"'],
])("fails on %s", async (_, path, text, hit) => {
  const result = await check({ [path]: text });
  expect(result.exitCode).toBe(1);
  expect(result.errors).toContain(hit);
});

test("fails when the glossary has no words to avoid", async () => {
  const result = await check({ "GLOSSARY.md": "# Glossary\n\n| Word | Meaning |\n|---|---|\n| mission | One agent. |\n" });
  expect(result.exitCode).toBe(1);
  expect(result.errors).toContain('GLOSSARY.md has no table of words under "## Words to avoid".');
});
