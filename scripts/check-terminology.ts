import { join } from "node:path";

const glossary = "GLOSSARY.md";
const heading = "## Words to avoid";
const row = /^\| *(?<word>[a-z]+) *\| *(?<write>.+?) *\|$/;
const flag = /--[a-z][a-z-]*/gi;
const codeSpan = /`[^`]*`/g;
const patterns = ["*.md", "{src,scripts,tests,docs}/**/*.{ts,tsx,md}", "skills/**/*.md"];
// Historical records, and the tests of old migrations, which write rows with the SQL of old versions.
const skipped = [new Bun.Glob("docs/audits/**"), new Bun.Glob("docs/proof.md"), new Bun.Glob("tests/core/database/old-migration.test.ts")];
// A line that names a word of another program, or an old config key that an error names, holds this marker with its reason.
const keep = "terminology: keep";

function quotedLines(file: string, text: string): string[] {
  let fenced = false;
  return text.split("\n").map((line) => {
    if (line.includes(keep)) return "";
    if (!file.endsWith(".md")) return line.replace(flag, " ");
    if (line.trimStart().startsWith("```")) fenced = !fenced;
    return fenced ? "" : line.replace(codeSpan, " ").replace(flag, " ");
  });
}

function words(line: string): string[] {
  return line
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/);
}

const root = process.cwd();
const section = (await Bun.file(join(root, glossary)).text()).split(`\n${heading}\n`)[1]?.split("\n## ")[0] ?? "";
const avoid = section.split("\n").flatMap((line) => {
  const { word, write } = row.exec(line)?.groups ?? {};
  return word === undefined || write === undefined ? [] : [{ word, write }];
});
if (avoid.length === 0) {
  console.error(`${glossary} has no table of words under "${heading}".`);
  process.exit(1);
}

const files = (await Promise.all(patterns.map((pattern) => Array.fromAsync(new Bun.Glob(pattern).scan({ cwd: root })))))
  .flat()
  .filter((file) => file !== glossary && !skipped.some((glob) => glob.match(file)));
const texts = await Promise.all(files.map(async (file) => ({ file, text: await Bun.file(join(root, file)).text() })));
const hits = texts.flatMap(({ file, text }) =>
  quotedLines(file, text).flatMap((line, index) =>
    words(line).flatMap((found) =>
      avoid
        .filter(({ word }) => found === word || found === `${word}s`)
        .map(({ write }) => `${file}:${index + 1}: "${found}" is a word to avoid in ${glossary}. Write ${write}.`),
    ),
  ),
);

if (hits.length > 0) {
  console.error(hits.join("\n"));
  process.exit(1);
}
console.log(`Checked ${files.length} files. No words to avoid.`);
