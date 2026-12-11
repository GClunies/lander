import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigError } from "../src/core/config/field.ts";
import { changeSetting, changeSettings, readSettings, type Setting } from "../src/core/config/settings.ts";

/** A folder with `config.toml`, and a Repo with a `.lander.toml` in `<root>/repo`. */
async function folder(config?: string) {
  const root = await mkdtemp(join(tmpdir(), "lander-settings-"));
  const file = join(root, "config.toml");
  if (config !== undefined) await Bun.write(file, config.replaceAll("<root>", root));
  await Bun.write(join(root, "repo", ".lander.toml"), "rungs = []\n");
  return { root, file, text: () => Bun.file(file).text().then((text) => text.replaceAll(root, "<root>")) };
}

function find(settings: Setting[], key: string): Setting {
  const setting = settings.find((s) => s.key === key);
  if (setting === undefined) throw new Error(`no setting ${key}`);
  return setting;
}

/** Changes the key to the text, and gives the new settings. */
async function change(file: string, key: string, text: string): Promise<Setting[]> {
  return changeSetting(file, find(await readSettings(file), key), text);
}

const commented = `# My settings
[chat]
height_percent = 40 # a taller chat

[harness.flywheel]
plan_skill = "grilling"
`;

test("the settings are the keys of config.toml in the order of the definition, with the value in the file or the default", async () => {
  const { file } = await folder(commented);
  const shown = (await readSettings(file)).map(({ key, text, isDefault, options }) => ({ key, text, isDefault, options }));
  const skill = (harness: string, name: string, text = "") => ({ key: `harness.${harness}.${name}_skill`, text, isDefault: text === "", options: [] });
  const skills = (harness: string) => ["plan", "work", "qa", "review", "writing"].map((name) => skill(harness, name, harness === "flywheel" && name === "plan" ? "grilling" : ""));
  const harness = (name: string, command: string) => [{ key: `harness.${name}.command`, text: command, isDefault: true, options: [] }, ...skills(name)];
  const gate = (name: string, text: string) => ({ key: `gates.${name}`, text, isDefault: true, options: ["ask", "auto"] });
  expect(shown).toEqual([
    { key: "mission.harness", text: "flywheel", isDefault: true, options: ["flywheel", "claude", "openai"] },
    { key: "mission.auto_resume", text: "true", isDefault: true, options: ["true", "false"] },
    { key: "mission.auto_start_label", text: "", isDefault: true, options: [] },
    { key: "mission.max_auto_missions", text: "", isDefault: true, options: [] },
    { key: "chat.harness", text: "", isDefault: true, options: ["flywheel", "claude", "openai", ""] },
    { key: "chat.command", text: "", isDefault: true, options: [] },
    { key: "chat.height_percent", text: "40", isDefault: false, options: [] },
    ...harness("flywheel", "flywheel"),
    ...harness("claude", "claude"),
    ...harness("openai", "codex"),
    { key: "notifications.channel", text: "macos", isDefault: true, options: ["macos", "none"] },
    { key: "notifications.quiet_time", text: "", isDefault: true, options: [] },
    gate("merge", "auto"),
    gate("promote_prod", "ask"),
    gate("start_project", "ask"),
    gate("post_review", "ask"),
    { key: "review_queue.enabled", text: "true", isDefault: true, options: ["true", "false"] },
    { key: "review_queue.only_matching", text: "false", isDefault: true, options: ["true", "false"] },
    { key: "review_queue.rules", text: "[]", isDefault: true, options: [] },
    { key: "repos", text: "[]", isDefault: true, options: [] },
  ]);
});

test("the menu shows each gate table of config.toml after the fixed keys, and a change writes that table", async () => {
  const { file, text } = await folder('[gates."crexi/*"]\nmerge = "ask"\n');
  const settings = await readSettings(file);
  expect(settings.map((s) => s.key).filter((key) => key.startsWith("gates."))).toEqual([
    "gates.merge",
    "gates.promote_prod",
    "gates.start_project",
    "gates.post_review",
    'gates."crexi/*".merge',
    'gates."crexi/*".promote_prod',
    'gates."crexi/*".start_project',
    'gates."crexi/*".post_review',
  ]);
  expect(find(settings, 'gates."crexi/*".merge')).toMatchObject({ text: "ask", isDefault: false, options: ["ask", "auto", ""] });
  await change(file, 'gates."crexi/*".post_review', "auto");
  expect(Bun.TOML.parse(await text())).toEqual({ gates: { "crexi/*": { merge: "ask", post_review: "auto" } } });
});

test("a change keeps the comments and the order of the file", async () => {
  const { file, text } = await folder(commented);
  await change(file, "chat.height_percent", "55");
  await change(file, "harness.flywheel.plan_skill", "pstack:poteto-mode");
  expect(await text()).toBe(commented.replace("40", "55").replace('"grilling"', '"pstack:poteto-mode"'));
});

test("a key that takes a string gets the text, and another key gets the TOML value of the text", async () => {
  const { root, file, text } = await folder("");
  await change(file, "harness.claude.work_skill", "40");
  await change(file, "review_queue.enabled", "false");
  await change(file, "review_queue.rules", '[{ title = "^fix" }, { paths = ["models/**"] }]');
  const settings = await change(file, "repos", `[{ path = "${root}/repo" }]`);
  expect(Bun.TOML.parse(await text())).toEqual({
    harness: { claude: { work_skill: "40" } },
    review_queue: { enabled: false, rules: [{ title: "^fix" }, { paths: ["models/**"] }] },
    repos: [{ path: "<root>/repo" }],
  });
  expect(find(settings, "review_queue.rules").text).toBe('[{ title = "^fix" }, { paths = ["models/**"] }]');
});

test("an empty text removes the key, so the key gets its default", async () => {
  const { file, text } = await folder(commented);
  const settings = await change(file, "chat.height_percent", "");
  expect(await text()).toBe(commented.replace("height_percent = 40 # a taller chat\n", ""));
  expect(find(settings, "chat.height_percent")).toMatchObject({ text: "30", isDefault: true });
});

test("the empty option of a key that can have no value removes the key", async () => {
  const { file, text } = await folder('[chat]\nharness = "claude"\n');
  expect(find(await change(file, "chat.harness", ""), "chat.harness")).toMatchObject({ text: "", isDefault: true });
  expect(await text()).toBe("[chat]\n");
});

test("a bad value throws the error of the loader and writes nothing", async () => {
  const { root, file, text } = await folder(commented);
  const bad = [
    { key: "chat.height_percent", value: "120", message: "<root>/config.toml: chat.height_percent must be an integer from 10 to 90." },
    { key: "chat.height_percent", value: "tall", message: "<root>/config.toml: chat.height_percent must be an integer from 10 to 90." },
    { key: "review_queue.enabled", value: "yes", message: "<root>/config.toml: review_queue.enabled must be true or false." },
    {
      key: "mission.auto_start_label",
      value: "lander",
      message: "<root>/config.toml: mission.max_auto_missions must be an integer from 1 to 100, because mission.auto_start_label has a value.",
    },
    {
      key: "review_queue.rules",
      value: '[{ title = "(" }]',
      message: '<root>/config.toml: review_queue.rules[0].title must be a regular expression, for example "^fix".',
    },
    {
      key: "repos",
      value: '[{ path = "<root>/none" }]',
      message: "<root>/none/.lander.toml: rungs must be a list of rungs, for example rungs = [] for a Repo with no deploy target.",
    },
  ];
  for (const { key, value, message } of bad) {
    const error = await change(file, key, value.replace("<root>", root)).then(() => undefined, (reason: unknown) => reason);
    expect(error).toBeInstanceOf(ConfigError);
    expect(error instanceof ConfigError ? error.message.replaceAll(root, "<root>") : "").toBe(message);
  }
  expect(await text()).toBe(commented);
});

test("a change makes config.toml when it does not exist", async () => {
  const { file, text } = await folder();
  await change(file, "mission.harness", "openai");
  expect(await text()).toBe('[mission]\nharness = "openai"\n');
});

test("the setup writes each change one time, after the check of the loader, and the file keeps its comments and its order", async () => {
  const { file, text } = await folder(commented);
  const settings = await changeSettings(file, new Map([["chat.height_percent", "60"], ["mission.harness", "claude"], ["harness.flywheel.plan_skill", ""]]));
  expect(await text()).toBe(`# My settings
[chat]
height_percent = 60 # a taller chat

[harness.flywheel]

[mission]
harness = "claude"
`);
  expect(find(settings, "mission.harness").text).toBe("claude");
});

test("a bad text among the changes of the setup writes nothing", async () => {
  const { file, text } = await folder(commented);
  const refused = await changeSettings(file, new Map([["mission.harness", "claude"], ["mission.auto_start_label", "lander"]])).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(ConfigError);
  expect((refused as ConfigError).message).toBe(`${file}: mission.max_auto_missions must be an integer from 1 to 100, because mission.auto_start_label has a value.`);
  expect(await text()).toBe(commented);
});

test("a new table of a table goes at the end of the file as a section, with no empty header and below the comments", async () => {
  const { file, text } = await folder(commented);
  await changeSettings(file, new Map([["harness.claude.command", "claude --model fable"], ["mission.harness", "claude"]]));
  expect(await text()).toBe(`${commented}
[mission]
harness = "claude"

[harness.claude]
command = "claude --model fable"
`);
  const empty = await folder("");
  await changeSettings(empty.file, new Map([["harness.claude.command", "claude --model fable"], ["harness.claude.work_skill", "grilling"]]));
  expect(await empty.text()).toBe('[harness.claude]\ncommand = "claude --model fable"\nwork_skill = "grilling"\n');
});
