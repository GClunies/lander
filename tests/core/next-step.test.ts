import { expect, test } from "bun:test";
import { join } from "node:path";
import { loadConfig } from "../../src/core/config/load.ts";
import { nextStep } from "../../src/core/config/next-step.ts";
import { scratchFolder } from "../scratch.ts";

const devRung = '[[rungs]]\nname = "dev"\nlive = [{ kind = "branch", branch = "develop" }]\npromote = { kind = "none" }\n';

/** The next step of a config.toml with the Repo `data` and its `.lander.toml`, or of no config.toml. */
async function stepOf(files: { config: string; repo: string } | undefined) {
  const root = scratchFolder("lander-next-step-");
  if (files !== undefined) {
    await Bun.write(join(root, "config.toml"), `${files.config}\n[[repos]]\npath = "${root}/data"\n`);
    await Bun.write(join(root, "data", ".lander.toml"), files.repo);
  }
  return nextStep(await loadConfig(join(root, "config.toml")));
}

test.each([
  { name: "no config.toml", files: undefined, step: { text: "add your first Repo", ask: "Ask your agent to set up Lander." } },
  { name: "a rung with no QA method", files: { config: "", repo: devRung }, step: { text: "name a QA skill for the rungs of data", ask: "Ask your agent to tune Lander." } },
])("the next setup step of $name", async ({ files, step }) => {
  expect(await stepOf(files)).toEqual(step);
});

test("a config with each step has no next step", async () => {
  expect(await stepOf({ config: "", repo: `${devRung}qa = { kind = "skill", skill = "qa" }\n` })).toBeUndefined();
});

test("rungs = [], no label of auto missions, and a review queue that is on with no rules are choices of the user, so they give no step", async () => {
  expect(await stepOf({ config: "[review_queue]\nenabled = true\nrules = []\n", repo: "rungs = []\n" })).toBeUndefined();
});
