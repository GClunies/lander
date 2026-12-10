import { Visitor } from "oxc-parser";
import type { HarnessName } from "../src/core/config/user-file.ts";
import { readSources, type Import, type Source } from "./sources.ts";

type Rule = { id: string; description: string; match: (i: Import) => boolean };

const layers = ["core", "harness", "telemetry", "board", "cli"];

/** The packages and the files of each harness. The type keeps the names equal to the harness names of the configuration. */
const harnesses = {
  flywheel: /flywheel/,
  claude: /claude|@anthropic-ai\//,
  openai: /openai|codex/,
} satisfies Record<HarnessName, RegExp>;

const rules: Rule[] = [
  {
    id: "ARCH-BOUNDARIES-001",
    description: "Only code in src/harness/<name> imports the SDK or the files of the harness <name>.",
    match: ({ file, specifier, target }) =>
      Object.entries(harnesses).some(([name, pattern]) => {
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

/** A path or an environment variable that names a configuration folder of a harness. */
const configurationFolder = /(^|[~/])\.(flywheel|claude|codex)\b|\b(FLYWHEEL_HOME|CLAUDE_CONFIG_DIR|CODEX_HOME)\b/;

const configurationRule = {
  id: "ARCH-BOUNDARIES-004",
  description: "No code in src names a configuration folder of a harness, or the environment variable that moves one.",
};

/** The strings and the names in the code of a file that name a configuration folder of a harness. */
function configurationNames({ file, program }: Source): string[] {
  if (!file.startsWith("src/")) return [];
  const names: string[] = [];
  const check = (text: string) => {
    if (configurationFolder.test(text)) names.push(text);
  };
  new Visitor({
    Literal(node) {
      if (typeof node.value === "string") check(node.value);
    },
    TemplateElement(node) {
      check(node.value.raw);
    },
    Identifier(node) {
      check(node.name);
    },
  }).visit(program);
  return names;
}

function layerRank(path: string): number {
  const [top, layer = ""] = path.split("/");
  return top === "src" ? layers.indexOf(layer) : -1;
}

const sources = await readSources(process.cwd());
const violations = [
  ...sources
    .flatMap((source) => source.imports)
    .flatMap((i) => rules.filter((rule) => rule.match(i)).map((rule) => `${rule.id} ${i.file} imports "${i.specifier}". ${rule.description}`)),
  ...sources.flatMap((source) =>
    configurationNames(source).map((name) => `${configurationRule.id} ${source.file} names "${name}". ${configurationRule.description}`),
  ),
];

if (violations.length > 0) {
  console.error(violations.join("\n"));
  process.exit(1);
}
console.log(`Checked ${sources.length} files. No boundary violations.`);
