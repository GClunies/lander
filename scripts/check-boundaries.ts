import { readSources, type Import } from "./sources.ts";

type Rule = { id: string; description: string; match: (i: Import) => boolean };

const layers = ["core", "harness", "telemetry", "board", "cli"];

const harnesses = [
  { name: "flywheel", pattern: /flywheel/ },
  { name: "claude", pattern: /claude|@anthropic-ai\// },
  { name: "openai", pattern: /openai|codex/ },
];

const rules: Rule[] = [
  {
    id: "ARCH-BOUNDARIES-001",
    description: "Only code in src/harness/<name> imports the SDK or the files of the harness <name>.",
    match: ({ file, specifier, target }) =>
      harnesses.some(({ name, pattern }) => {
        const adapter = `src/harness/${name}/`;
        if (file.startsWith(adapter)) return false;
        if (!target?.startsWith("src/")) return pattern.test(specifier);
        return target.startsWith(adapter) && file.startsWith("src/") && !/^src\/harness\/[^/]+$/.test(file);
      }),
  },
  {
    id: "ARCH-BOARD-001",
    description: "Only code in src/board imports solid-js or @opentui/solid.",
    match: ({ file, specifier }) => file.startsWith("src/") && !file.startsWith("src/board/") && /^(solid-js|@opentui\/solid)(\/|$)/.test(specifier),
  },
  {
    id: "ARCH-BOUNDARIES-003",
    description: `A layer never imports a higher layer. The layers from low to high are ${layers.join(", ")}.`,
    match: ({ file, target }) => target !== undefined && layerRank(file) >= 0 && layerRank(target) > layerRank(file),
  },
];

function layerRank(path: string): number {
  const [top, layer = ""] = path.split("/");
  return top === "src" ? layers.indexOf(layer) : -1;
}

const sources = await readSources(process.cwd());
const violations = sources
  .flatMap((source) => source.imports)
  .flatMap((i) => rules.filter((rule) => rule.match(i)).map((rule) => `${rule.id} ${i.file} imports "${i.specifier}". ${rule.description}`));

if (violations.length > 0) {
  console.error(violations.join("\n"));
  process.exit(1);
}
console.log(`Checked ${sources.length} files. No boundary violations.`);
