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

const rules = '[review_queue]\nrules = [{ title = "^fix" }]\n';

test.each([
  { name: "no config.toml", files: undefined, step: { text: "add your first Repo", ask: "Ask your agent to set up Lander." } },
  { name: "a rung with no QA method", files: { config: rules, repo: devRung }, step: { text: "name a QA skill for the rungs of data", ask: "Ask your agent to tune Lander." } },
  {
    name: "a review queue with no rules",
    files: { config: '[harness.flywheel]\nqa_skill = "qa"\n', repo: devRung },
    step: { text: "add the rules of the review queue", ask: "Ask your agent to tune Lander." },
  },
])("the next setup step of $name", async ({ files, step }) => {
  expect(await stepOf(files)).toEqual(step);
});

test("a config with each step has no next step, and a review queue that is off needs no rules", async () => {
  const repo = `${devRung}qa = { kind = "skill", skill = "qa" }\n`;
  expect(await stepOf({ config: rules, repo })).toBeUndefined();
  expect(await stepOf({ config: "[review_queue]\nenabled = false\n", repo })).toBeUndefined();
});

test("rungs = [] and no label of auto missions are choices of the user, so they give no step", async () => {
  expect(await stepOf({ config: rules, repo: "rungs = []\n" })).toBeUndefined();
});
