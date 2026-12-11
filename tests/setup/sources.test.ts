import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AbsolutePath } from "../../src/core/config/user-file.ts";
import { githubRepositoryOf, setupSources } from "../../src/telemetry/setup.ts";

test("the GitHub repository of each form of the URL of a git remote", () => {
  expect(githubRepositoryOf("git@github.com:acme/data.git")).toBe("acme/data");
  expect(githubRepositoryOf("ssh://git@github.com/acme/data.git")).toBe("acme/data");
  expect(githubRepositoryOf("https://github.com/acme/data")).toBe("acme/data");
  expect(githubRepositoryOf("https://github.com/acme/data.git")).toBe("acme/data");
  expect(githubRepositoryOf("https://token@github.com/acme/data.git/")).toBe("acme/data");
  expect(githubRepositoryOf("https://gitlab.com/acme/data.git")).toBeUndefined();
});

test("the remotes of a folder are the GitHub repositories of its git remotes, and a folder with no remote has none", async () => {
  const root = await mkdtemp(join(tmpdir(), "lander-remotes-"));
  const folder = join(root, "data") as AbsolutePath;
  await Bun.$`git init -q ${folder}`;
  const sources = setupSources(join(root, "home"));
  expect(await sources.remotes(folder)).toEqual([]);
  await Bun.$`git -C ${folder} remote add origin git@github.com:acme/data.git`;
  await Bun.$`git -C ${folder} remote add upstream https://github.com/octo/data`;
  await Bun.$`git -C ${folder} remote add mirror https://example.com/acme/data.git`;
  expect(await sources.remotes(folder)).toEqual(["acme/data", "octo/data"]);
});
