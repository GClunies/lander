/**
 * The glob patterns, from the root of the repo, of each file that the binary comes from: its sources, the skills and the docs that it holds
 * as text, its lockfile, its package file, and the build script with this list. `scripts/build.ts` hashes these files into the build, and
 * `scripts/release.ts` releases a new binary only after a commit that changes one of them.
 */
export const binarySources = [
  "src/**",
  "skills/**",
  "GLOSSARY.md",
  "docs/configuration.md",
  "bun.lock",
  "package.json",
  "scripts/build.ts",
  "scripts/binary-sources.ts",
];
