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

// The build of the binary is a hash of its sources, its lockfile, and this script, so two binaries of the same code have the same build.
const hash = new Bun.CryptoHasher("sha256");
for (const path of [...new Bun.Glob("{src/**,bun.lock,package.json,scripts/build.ts}").scanSync({ cwd: root })].sort()) {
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

// Bun 1.3.12 writes a truncated code signature, and macOS kills the binary: https://github.com/oven-sh/bun/issues/29120
await Bun.$`codesign --remove-signature ${outfile}`;
await Bun.$`codesign --force --sign - ${outfile}`;
