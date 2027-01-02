import { expect, test } from "bun:test";
import { join } from "node:path";
import { ConfigError } from "../src/core/config/field.ts";
import { changeSetting, readSettings, type Setting } from "../src/core/config/settings.ts";
import { scratchFolder } from "./scratch.ts";

/** A folder with `config.toml`, and a Repo with a `.lander.toml` in `<root>/repo`. */
async function folder(config?: string) {
  const root = scratchFolder("lander-settings-");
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
[agent]
auto_resume = false # resume by hand

[harness.flywheel]
work_skill = "grilling"
`;

test("the settings are the keys of config.toml in the order of the definition, with the value in the file or the default", async () => {
  const { file } = await folder(commented);
  const shown = (await readSettings(file)).map(({ key, text, isDefault, options }) => ({ key, text, isDefault, options }));
  const skill = (harness: string, name: string, text = "") => ({ key: `harness.${harness}.${name}_skill`, text, isDefault: text === "", options: [] });
  const skills = (harness: string) => [
    ...["work", "qa", "review"].map((name) => skill(harness, name, harness === "flywheel" && name === "work" ? "grilling" : "")),
    { key: `harness.${harness}.writing_skill`, text: "lander-writing", isDefault: true, options: [] },
  ];
  const harness = (name: string, command: string) => [{ key: `harness.${name}.command`, text: command, isDefault: true, options: [] }, ...skills(name)];
  const gate = (name: string, text: string) => ({ key: `gates.${name}`, text, isDefault: true, options: ["ask", "auto"] });
  expect(shown).toEqual([
    { key: "agent.harness", text: "flywheel", isDefault: true, options: ["flywheel", "claude", "openai"] },
    { key: "agent.auto_resume", text: "false", isDefault: false, options: ["true", "false"] },
    { key: "agent.branch_prefix", text: "lander/", isDefault: true, options: [] },
    ...harness("flywheel", "flywheel"),
    ...harness("claude", "claude"),
    ...harness("openai", "codex"),
    { key: "notifications.channel", text: "macos", isDefault: true, options: ["macos", "none"] },
    { key: "notifications.quiet_time", text: "", isDefault: true, options: [] },
    gate("merge", "ask"),
    gate("promote_prod", "ask"),
    gate("start_project", "ask"),
    gate("post_review", "ask"),
    gate("end_agent", "ask"),
    gate("close_issue", "ask"),
    { key: "review_queue.enabled", text: "true", isDefault: true, options: ["true", "false"] },
    { key: "review_queue.only_matching", text: "false", isDefault: true, options: ["true", "false"] },
    { key: "review_queue.rules", text: "[]", isDefault: true, options: [] },
    { key: "repos", text: "[]", isDefault: true, options: [] },
    { key: "board.columns", text: '["phase", "status", "estimate", "blockers", "pr", "agent", "updated"]', isDefault: true, options: [] },
    { key: "linear.status_names", text: "{}", isDefault: true, options: [] },
    { key: "theme", text: "lander", isDefault: true, options: ["lander", "system"] },
    { key: "release_check_minutes", text: "5", isDefault: true, options: [] },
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
    "gates.end_agent",
    "gates.close_issue",
    'gates."crexi/*".merge',
    'gates."crexi/*".promote_prod',
    'gates."crexi/*".start_project',
    'gates."crexi/*".post_review',
    'gates."crexi/*".end_agent',
    'gates."crexi/*".close_issue',
  ]);
  expect(find(settings, 'gates."crexi/*".merge')).toMatchObject({ text: "ask", isDefault: false, options: ["ask", "auto", ""] });
  await change(file, 'gates."crexi/*".post_review', "auto");
  expect(Bun.TOML.parse(await text())).toEqual({ gates: { "crexi/*": { merge: "ask", post_review: "auto" } } });
});

test("a change keeps the comments and the order of the file", async () => {
  const { file, text } = await folder(commented);
  await change(file, "agent.auto_resume", "true");
  await change(file, "harness.flywheel.work_skill", "pstack:poteto-mode");
  expect(await text()).toBe(commented.replace("= false", "= true").replace('"grilling"', '"pstack:poteto-mode"'));
});

test("a change of the columns or of the short names keeps the comments and the order of the file", async () => {
  const start = `[board]
columns = ["phase", "status"] # mine

[linear.status_names]
# The review
"Waiting for Code Review" = "In Review" # long
"Waiting for QA" = "QA"

[agent]
auto_resume = false # resume by hand
`;
  const { file, text } = await folder(start);
  await change(file, "board.columns", '["status", "phase", "labels"]');
  const names = '{ "Waiting for Code Review" = "Review", "Waiting for QA" = "QA", "Ready for Release" = "Ready" }';
  await change(file, "linear.status_names", names);
  const changed = start
    .replace('["phase", "status"]', '["status", "phase", "labels"]')
    .replace('"In Review"', '"Review"')
    .replace('= "QA"\n', '= "QA"\n"Ready for Release" = "Ready"\n');
  expect(await text()).toBe(changed);
  expect(find(await readSettings(file), "linear.status_names")).toMatchObject({ text: names, isDefault: false });

  await change(file, "board.columns", "[]");
  expect(find(await readSettings(file), "board.columns")).toMatchObject({ text: "[]", isDefault: false });
  await change(file, "linear.status_names", "");
  expect(find(await readSettings(file), "linear.status_names")).toMatchObject({ text: "{}", isDefault: true });
  expect(await text()).toEndWith("\n[agent]\nauto_resume = false # resume by hand\n");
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
  const settings = await change(file, "notifications.channel", "none");
  expect(find(settings, "notifications.channel")).toMatchObject({ text: "none", isDefault: false });
  expect(find(await change(file, "notifications.channel", ""), "notifications.channel")).toMatchObject({ text: "macos", isDefault: true });
  expect(await text()).toBe(`${commented}\n[notifications]\n`);
});

test("the empty option of a key that can have no value removes the key", async () => {
  const { file, text } = await folder('[gates."crexi/*"]\nmerge = "ask"\n');
  expect(find(await change(file, 'gates."crexi/*".merge', ""), 'gates."crexi/*".merge')).toMatchObject({ text: "", isDefault: true });
  expect(await text()).toBe('[gates."crexi/*"]\n');
});

test("a bad value throws the error of the loader and writes nothing", async () => {
  const { root, file, text } = await folder(commented);
  const bad = [
    { key: "agent.auto_resume", value: "1", message: "<root>/config.toml: agent.auto_resume must be true or false." },
    { key: "agent.auto_resume", value: "tall", message: "<root>/config.toml: agent.auto_resume must be true or false." },
    { key: "review_queue.enabled", value: "yes", message: "<root>/config.toml: review_queue.enabled must be true or false." },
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

test("a key at the root of config.toml goes above the first table", async () => {
  const { file, text } = await folder(commented);
  const settings = await change(file, "theme", "system");
  expect(find(settings, "theme")).toMatchObject({ text: "system", isDefault: false });
  expect(await text()).toBe(`theme = "system"\n\n${commented}`);
});

test("a change makes config.toml when it does not exist", async () => {
  const { file, text } = await folder();
  await change(file, "agent.harness", "openai");
  expect(await text()).toBe('[agent]\nharness = "openai"\n');
});

test("a new table of a table goes at the end of the file as a section, with no empty header and below the comments", async () => {
  const { file, text } = await folder(commented);
  await change(file, "harness.claude.command", "claude --model fable");
  expect(await text()).toBe(`${commented}
[harness.claude]
command = "claude --model fable"
`);
  const empty = await folder("");
  await change(empty.file, "harness.claude.command", "claude --model fable");
  await change(empty.file, "harness.claude.work_skill", "grilling");
  expect(await empty.text()).toBe('[harness.claude]\ncommand = "claude --model fable"\nwork_skill = "grilling"\n');
});
