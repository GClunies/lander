import type { Kind } from "./kind.ts";

/** The kind modules, as paths from this folder. Each one default-exports one kind. */
export const kindModules = [...new Bun.Glob("kinds/**/*.ts").scanSync(import.meta.dir)].sort();

async function load(path: string): Promise<Kind> {
  const module: { default: Kind } = await import(`./${path}`);
  return module.default;
}

// The binary has no folder to scan, so scripts/build.ts replaces this module with static imports of kindModules.
export const kinds: Kind[] = await Promise.all(kindModules.map(load));
