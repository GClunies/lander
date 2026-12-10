import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";

const docs = `${import.meta.dir}/../docs`;
const corpora = [
  { folder: "product-intent", prefix: "PROD" },
  { folder: "architecture-intent", prefix: "ARCH" },
];

const rule = /^- `(?<id>[A-Z]+-[A-Z]+(?:-[A-Z]+)*-\d{3})` (?<statement>.+)$/;

function problems(prefix: string, fileName: string, text: string): string[] {
  const area = fileName.replace(/\.md$/, "");
  if (!/^[a-z]+(-[a-z]+)*$/.test(area)) return [`${fileName}: the file name is not lowercase words with hyphens`];
  const [heading = "", ...lines] = text.trimEnd().split("\n");
  const found = heading.startsWith("# ") ? [] : [`${fileName}: the first line is not a # heading`];
  const ids = new Set<string>();
  for (const line of lines.filter((l) => l.trim() !== "")) {
    const { id, statement } = rule.exec(line)?.groups ?? {};
    if (id === undefined || statement === undefined) {
      found.push(`${fileName}: "${line}" is not a rule`);
      continue;
    }
    if (!id.startsWith(`${prefix}-${area.toUpperCase()}-`)) found.push(`${fileName}: ${id} does not start with ${prefix}-${area.toUpperCase()}-`);
    if (ids.has(id)) found.push(`${fileName}: ${id} is not unique`);
    ids.add(id);
    const prose = statement.replace(/`[^`]*`/g, "code");
    if (!/[.!?]$/.test(prose) || /[.!?] /.test(prose)) found.push(`${fileName}: ${id} is not one sentence`);
  }
  return found;
}

test.each(corpora)("each file in $folder has the shape of the contract", async ({ folder, prefix }) => {
  const names = await readdir(`${docs}/${folder}`);
  expect(names).toContain("README.md");
  const rules = names.filter((name) => name !== "README.md");
  const found = await Promise.all(rules.map(async (name) => problems(prefix, name, await Bun.file(`${docs}/${folder}/${name}`).text())));
  expect(found.flat()).toEqual([]);
});

test("the shape check finds each kind of problem", () => {
  const text = [
    "# Board",
    "- `PROD-BOARD-001` The board shows each Repo.",
    "- `PROD-BOARD-001` The board shows each Project.",
    "- `ARCH-BOARD-002` The board shows each Issue.",
    "- `PROD-RUNG-003` The board shows each rung.",
    "- `PROD-BOARD-004` The board shows each payload. It shows its stage.",
    "- `PROD-BOARD-005` The board shows each mission",
    "The board is in `src/board`.",
  ].join("\n");
  expect(problems("PROD", "board.md", text)).toEqual([
    "board.md: PROD-BOARD-001 is not unique",
    "board.md: ARCH-BOARD-002 does not start with PROD-BOARD-",
    "board.md: PROD-RUNG-003 does not start with PROD-BOARD-",
    "board.md: PROD-BOARD-004 is not one sentence",
    "board.md: PROD-BOARD-005 is not one sentence",
    'board.md: "The board is in `src/board`." is not a rule',
  ]);
  expect(problems("PROD", "Board.md", text)).toEqual(["Board.md: the file name is not lowercase words with hyphens"]);
  expect(problems("PROD", "board.md", "Board\n")).toEqual(["board.md: the first line is not a # heading"]);
});
