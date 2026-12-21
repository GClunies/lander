import { join } from "node:path";
import solidPlugin from "@opentui/solid/bun-plugin";
import { kindModules } from "../src/core/config/kinds.ts";

const kindsModule = Bun.resolveSync("../src/core/config/kinds.ts", import.meta.dir);
const buildModule = Bun.resolveSync("../src/telemetry/process/build.ts", import.meta.dir);
const root = join(import.meta.dir, "..");

const outfile = "dist/lander";

// The binary has no folder to scan for kind modules, so its kinds module imports each one.
const kinds = [
  ...kindModules.map((path, index) => `import kind${index} from "./${path}";`),
  `export const kinds = [${kindModules.map((_, index) => `kind${index}`).join(", ")}];`,
].join("\n");

// The build of the binary is a hash of each file that the binary comes from: its sources, the skills and the docs that it holds as
// text, its lockfile, its package file, and this script. So two binaries of the same code have the same build. A pattern that finds no file
// stops the build, because the build would then miss each change of that file.
const files = ["src/**", "skills/**", "GLOSSARY.md", "docs/configuration.md", "bun.lock", "package.json", "scripts/build.ts"].flatMap((pattern) => {
  const found = [...new Bun.Glob(pattern).scanSync({ cwd: root })];
  if (found.length === 0) throw new Error(`The build found no file for the pattern ${pattern} in ${root}.`);
  return found;
});
const hash = new Bun.CryptoHasher("sha256");
for (const path of files.sort()) {
  hash.update(path);
  hash.update(await Bun.file(join(root, path)).bytes());
}
const build = `export const build = "${hash.digest("hex").slice(0, 12)}";`;

await Bun.build({
  entrypoints: ["src/cli/main.ts"],
  files: { [kindsModule]: kinds, [buildModule]: build },
  plugins: [solidPlugin],
  compile: { outfile, autoloadDotenv: false, autoloadBunfig: false },
});
