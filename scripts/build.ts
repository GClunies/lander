import solidPlugin from "@opentui/solid/bun-plugin";
import { kindModules } from "../src/core/config/kinds.ts";

const kindsModule = Bun.resolveSync("../src/core/config/kinds.ts", import.meta.dir);

const outfile = "dist/lander";

// The binary has no folder to scan for kind modules, so its kinds module imports each one.
const kinds = [
  ...kindModules.map((path, index) => `import kind${index} from "./${path}";`),
  `export const kinds = [${kindModules.map((_, index) => `kind${index}`).join(", ")}];`,
].join("\n");

await Bun.build({
  entrypoints: ["src/cli/main.ts"],
  files: { [kindsModule]: kinds },
  plugins: [solidPlugin],
  compile: { outfile, autoloadDotenv: false, autoloadBunfig: false },
});

// Bun 1.3.12 writes a truncated code signature, and macOS kills the binary: https://github.com/oven-sh/bun/issues/29120
await Bun.$`codesign --remove-signature ${outfile}`;
await Bun.$`codesign --force --sign - ${outfile}`;
