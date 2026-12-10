import { dirname, join, relative, resolve } from "node:path";
import { parseSync } from "oxc-parser";

type Import = { file: string; specifier: string; target: string | undefined };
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
    id: "ARCH-BOUNDARIES-003",
    description: `A layer never imports a higher layer. The layers from low to high are ${layers.join(", ")}.`,
    match: ({ file, target }) => target !== undefined && layerRank(file) >= 0 && layerRank(target) > layerRank(file),
  },
];

function layerRank(path: string): number {
  const [top, layer = ""] = path.split("/");
  return top === "src" ? layers.indexOf(layer) : -1;
}

function specifiers(file: string, source: string): string[] {
  const { module } = parseSync(file, source);
  return [
    ...module.staticImports.map((i) => i.moduleRequest.value),
    ...module.staticExports.flatMap((e) => e.entries.flatMap((entry) => entry.moduleRequest?.value ?? [])),
    ...module.dynamicImports.flatMap((i) => {
      const literal = /^(["'`])(.*)\1$/.exec(source.slice(i.moduleRequest.start, i.moduleRequest.end));
      return literal?.[2] ?? [];
    }),
  ];
}

const root = process.cwd();

function resolveTarget(file: string, specifier: string): string | undefined {
  if (!specifier.startsWith(".") && !specifier.startsWith("/")) return undefined;
  return relative(root, resolve(root, dirname(file), specifier));
}

const files = await Array.fromAsync(new Bun.Glob("{src,scripts,tests}/**/*.{ts,tsx}").scan({ cwd: root }));
const imports = await Promise.all(
  files.map(async (file) => {
    const source = await Bun.file(join(root, file)).text();
    return specifiers(file, source).map((specifier) => ({ file, specifier, target: resolveTarget(file, specifier) }));
  }),
);
const violations = imports
  .flat()
  .flatMap((i) => rules.filter((rule) => rule.match(i)).map((rule) => `${rule.id} ${i.file} imports "${i.specifier}". ${rule.description}`));

if (violations.length > 0) {
  console.error(violations.join("\n"));
  process.exit(1);
}
console.log(`Checked ${files.length} files. No boundary violations.`);
