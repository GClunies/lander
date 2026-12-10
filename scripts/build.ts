import solidPlugin from "@opentui/solid/bun-plugin";

const outfile = "dist/lander";

await Bun.build({
  entrypoints: ["src/cli/main.ts"],
  plugins: [solidPlugin],
  compile: { outfile, autoloadDotenv: false, autoloadBunfig: false },
});

// Bun 1.3.12 writes a truncated code signature, and macOS kills the binary: https://github.com/oven-sh/bun/issues/29120
await Bun.$`codesign --remove-signature ${outfile}`;
await Bun.$`codesign --force --sign - ${outfile}`;
