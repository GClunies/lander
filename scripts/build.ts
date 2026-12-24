import { join } from "node:path";
import { parseArgs } from "node:util";
import solidPlugin from "@opentui/solid/bun-plugin";
import { kindModules } from "../src/core/config/kinds.ts";
import { binarySources } from "./binary-sources.ts";

// The version of a release binary comes from `--version`. Each other build has the version `source`. An unknown argument, or `--version`
// with no value, stops the build.
const { values } = parseArgs({ args: Bun.argv.slice(2), options: { version: { type: "string", default: "source" } } });

const kindsModule = Bun.resolveSync("../src/core/config/kinds.ts", import.meta.dir);
const buildModule = Bun.resolveSync("../src/telemetry/process/build.ts", import.meta.dir);
const root = join(import.meta.dir, "..");

const outfile = "dist/lander";

// The binary has no folder to scan for kind modules, so its kinds module imports each one.
const kinds = [
  ...kindModules.map((path, index) => `import kind${index} from "./${path}";`),
  `export const kinds = [${kindModules.map((_, index) => `kind${index}`).join(", ")}];`,
].join("\n");

// The build of the binary is a hash of its version and of each file that the binary comes from, so two binaries of the same code and version
// have the same build, and a source build and a release build of one commit have two builds, because only a release build checks for
// releases. A pattern that finds no file stops the build, because the build would then miss each change of that file.
const files = binarySources.flatMap((pattern) => {
  const found = [...new Bun.Glob(pattern).scanSync({ cwd: root })];
  if (found.length === 0) throw new Error(`The build found no file for the pattern ${pattern} in ${root}.`);
  return found;
});
const hash = new Bun.CryptoHasher("sha256").update(values.version);
for (const path of files.sort()) {
  hash.update(path);
  hash.update(await Bun.file(join(root, path)).bytes());
}
const identity = [
  `export const build = ${JSON.stringify(hash.digest("hex").slice(0, 12))};`,
  `export const version = ${JSON.stringify(values.version)};`,
].join("\n");

await Bun.build({
  entrypoints: ["src/cli/main.ts"],
  files: { [kindsModule]: kinds, [buildModule]: identity },
  plugins: [solidPlugin],
  compile: { outfile, autoloadDotenv: false, autoloadBunfig: false },
});
