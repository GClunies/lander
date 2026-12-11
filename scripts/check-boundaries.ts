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

/** The paths and the environment variable that name the configuration folders of each harness. */
const configurationFolders = {
  flywheel: /(^|[~/])\.flywheel\b|\bFLYWHEEL_HOME\b/,
  claude: /(^|[~/])\.claude\b|\bCLAUDE_CONFIG_DIR\b/,
  openai: /(^|[~/])\.codex\b|\bCODEX_HOME\b/,
} satisfies Record<HarnessName, RegExp>;

const configurationRule = {
  id: "ARCH-BOUNDARIES-004",
  description:
    "No code in src names a configuration folder of a harness, or the environment variable that moves one, except the check and the repair commands of a shared skill folder in the adapter of that harness.",
};

/** The commands of a shared skill folder that an adapter gives to the user. Only in them can an adapter name its own configuration folder. */
const commandKeys = new Set(["check", "repair"]);

/** The places of the `check` and `repair` properties in the code. */
function commandRanges(program: Source["program"]): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  new Visitor({
    Property(node) {
      if (node.key.type === "Identifier" && commandKeys.has(node.key.name)) ranges.push({ start: node.start, end: node.end });
    },
  }).visit(program);
  return ranges;
}

/** The strings and the names in the code of a file that name a configuration folder of a harness. */
function configurationNames({ file, program }: Source): string[] {
  if (!file.startsWith("src/")) return [];
  const own = Object.keys(configurationFolders).find((name) => file.startsWith(`src/harness/${name}/`));
  const commands = own === undefined ? [] : commandRanges(program);
  const names: string[] = [];
  const check = (text: string, node: { start: number; end: number }) => {
    const named = Object.entries(configurationFolders).filter(([, pattern]) => pattern.test(text));
    const inCommand = commands.some(({ start, end }) => node.start >= start && node.end <= end);
    if (named.some(([name]) => name !== own || !inCommand)) names.push(text);
  };
  new Visitor({
    Literal(node) {
      if (typeof node.value === "string") check(node.value, node);
    },
    TemplateElement(node) {
      check(node.value.raw, node);
    },
    Identifier(node) {
      check(node.name, node);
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
