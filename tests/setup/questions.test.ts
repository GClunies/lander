import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import setupSkill from "../../skills/lander-setup/SKILL.md" with { type: "text" };
import { pressSetup, questionOf, type Setup, setupLines, startSetup, withCheck, withFact } from "../../src/board/setup/flow.ts";
import { itemsOf, walk } from "../../src/board/setup/questions.ts";
import { readDraft } from "../../src/core/config/settings.ts";
import type { SharedSkill } from "../../src/core/config/skills.ts";
import type { AbsolutePath, SkillName } from "../../src/core/config/user-file.ts";

/** A home folder with a config.toml of the test and a Repo with a .lander.toml, and the draft of the setup on that config.toml. */
async function draftOf(toml: string) {
  const home = await mkdtemp(join(tmpdir(), "lander-setup-"));
  const repo = join(home, "repos", "data");
  await Bun.write(join(repo, ".lander.toml"), "rungs = []\n");
  const file = join(home, ".config", "lander", "config.toml");
  await Bun.write(file, toml.replaceAll("<repo>", repo));
  return { home, repo, file, draft: await readDraft(file) };
}

const skills = (shared: SharedSkill[]) => new Map([["skills", { kind: "ready", value: shared } as const]]);
const home = (name: string): SharedSkill => ({ name: name as SkillName, folder: "home" });
const titles = (questions: { title: string }[]) => questions.map(({ title }) => title);

test("the questions follow the order of the setup skill, and each key of the skill has a key in config.toml", async () => {
  const { draft } = await draftOf("");
  const { questions, texts } = walk(draft, skills([]), new Map());
  expect(titles(questions)).toEqual([
    "mission.harness",
    "harness.flywheel.command",
    "chat.harness",
    "chat.command",
    "chat.command · model",
    "chat.command · effort",
    "chat.height_percent",
    "harness.flywheel.plan_skill",
    "harness.flywheel.work_skill",
    "harness.flywheel.qa_skill",
    "harness.flywheel.review_skill",
    "harness.flywheel.writing_skill",
    "repos",
    "gates.merge",
    "gates.promote_prod",
    "gates.start_project",
    "gates.post_review",
    "notifications.channel",
    "notifications.quiet_time · from",
    "mission.auto_resume",
    "mission.auto_start_label",
    "review_queue.enabled",
    "review_queue.only_matching",
    "review_queue.rules",
  ]);
  // Each question keeps the current value, so a setup with no answer changes nothing.
  expect(texts).toEqual(new Map());
  expect(questions[0]?.help).toBe("The harness that runs each mission in its Rex tab.");
});

test("the setup skill is a list of keys with their help, and a bad line stops Lander", () => {
  expect(itemsOf(setupSkill)[0]).toEqual({ key: "mission.harness", help: "The harness that runs each mission in its Rex tab." });
  expect(() => itemsOf("## Questions\n\n- mission.harness: no code font\n")).toThrow('a question is "- `key`: help", not "- mission.harness: no code font"');
});

test("the options of a key with fixed values come from the typed definition, with the current value selected first", async () => {
  const { draft } = await draftOf('[gates]\nmerge = "ask"\n');
  const { questions } = walk(draft, skills([]), new Map());
  const options = (title: string) => {
    const question = questions.find((q) => q.title === title);
    return question?.ask.kind === "list" ? { texts: question.ask.options.map(({ text }) => text), current: question.current } : undefined;
  };
  expect(options("mission.harness")).toEqual({ texts: ["flywheel", "claude", "openai"], current: "flywheel" });
  expect(options("chat.harness")).toEqual({ texts: ["flywheel", "claude", "openai", ""], current: "" });
  expect(options("gates.merge")).toEqual({ texts: ["ask", "auto"], current: "ask" });
  expect(options("notifications.channel")).toEqual({ texts: ["macos", "none"], current: "macos" });
  expect(options("mission.auto_resume")).toEqual({ texts: ["true", "false"], current: "true" });
  expect(options("chat.height_percent")).toEqual({ texts: ["10", "20", "30", "40", "50", "60", "70", "80", "90"], current: "30" });
});

test("a question that depends on an answer shows only when it applies", async () => {
  const { draft, repo } = await draftOf('[[repos]]\npath = "<repo>"\ngithub = ["acme/data"]\n');
  const facts = new Map([
    ["skills", { kind: "ready", value: [] } as const],
    [`remotes ${repo}`, { kind: "ready", value: ["acme/data"] } as const],
    ["labels acme/data", { kind: "ready", value: ["bug", "lander"] } as const],
    ["teams", { kind: "ready", value: ["DATA", "WEB"] } as const],
  ]);
  const asked = (answers: Record<string, string>) => titles(walk(draft, facts, new Map(Object.entries(answers))).questions);
  expect(asked({})).not.toContain("mission.max_auto_missions");
  expect(asked({ "mission.auto_start_label": "lander" })).toContain("mission.max_auto_missions");
  expect(asked({})).toContain("repos[0].linear");
  expect(asked({}).filter((title) => title === "repos[0].linear")).toHaveLength(1);
  expect(asked({ "repos[0].linear · uses": "yes" }).filter((title) => title === "repos[0].linear")).toHaveLength(2);
  expect(asked({ "notifications.channel": "none" })).not.toContain("notifications.quiet_time · from");
  expect(asked({ "notifications.quiet_time · from": "22:00" })).toContain("notifications.quiet_time · to");
  expect(asked({ "review_queue.enabled": "false" })).not.toContain("review_queue.only_matching");
  expect(asked({ "review_queue.enabled": "false" })).not.toContain("review_queue.rules");

  const { texts } = walk(draft, facts, new Map(Object.entries({ "mission.auto_start_label": "lander", "repos[0].linear · uses": "yes", "repos[0].linear": '["DATA"]', "notifications.quiet_time · from": "22:00", "notifications.quiet_time · to": "07:00" })));
  expect(texts).toEqual(new Map([["repos", `[{ path = "${repo}", github = ["acme/data"], linear = ["DATA"] }]`], ["notifications.quiet_time", "22:00-07:00"], ["mission.auto_start_label", "lander"], ["mission.max_auto_missions", "1"]]));
});

test("the command of a harness is a set of options: the setup adds only the flags that the answers select", async () => {
  const { draft } = await draftOf('[mission]\nharness = "claude"\n');
  const answers = new Map([
    ["harness.claude.command · model", "fable"],
    ["harness.claude.command · permission mode", "auto"],
  ]);
  const { questions, texts } = walk(draft, skills([]), answers);
  const parts = questions.filter(({ title }) => title.startsWith("harness.claude.command"));
  expect(titles(parts)).toEqual(["harness.claude.command", "harness.claude.command · model", "harness.claude.command · permission mode", "harness.claude.command · effort"]);
  expect(parts[0]?.ask.kind === "list" && parts[0].ask.options.map(({ label }) => label)).toEqual(["claude", "a command of my own"]);
  expect(parts[1]?.ask.kind === "list" && parts[1].ask.options.map(({ label }) => label)).toEqual(["the default of the harness", "fable", "opus", "sonnet", "haiku"]);
  expect(parts[3]?.notes("high")).toEqual(["The command: claude --model fable --permission-mode auto --effort high"]);
  expect(texts.get("harness.claude.command")).toBe("claude --model fable --permission-mode auto");
});

test("the current command selects its options first, and a command that no options give is a command of my own", async () => {
  const selected = async (command: string) => {
    const { draft } = await draftOf(`[mission]\nharness = "claude"\n[harness.claude]\ncommand = "${command}"\n`);
    return walk(draft, skills([]), new Map()).questions.filter(({ title }) => title.startsWith("harness.claude.command")).map(({ title, current }) => [title, current]);
  };
  expect(await selected("claude --model opus --effort high")).toEqual([
    ["harness.claude.command", "claude"],
    ["harness.claude.command · model", "opus"],
    ["harness.claude.command · permission mode", ""],
    ["harness.claude.command · effort", "high"],
  ]);
  expect(await selected("FOO=1 claude --model opus")).toEqual([
    ["harness.claude.command", "a command of my own"],
    ["harness.claude.command · a command of my own", "FOO=1 claude --model opus"],
  ]);
});

test("Flywheel has no option for the command of a mission, and the chat command of Flywheel has a model and an effort", async () => {
  const { draft } = await draftOf("");
  const { questions } = walk(draft, skills([]), new Map([["harness.flywheel.command", "a command of my own"], ["harness.flywheel.command · own", "flywheel --project-root ~/x"]]));
  expect(titles(questions).filter((title) => title.includes(".command"))).toEqual([
    "harness.flywheel.command",
    "harness.flywheel.command · a command of my own",
    "chat.command",
    "chat.command · model",
    "chat.command · effort",
  ]);
  const model = questions.find(({ title }) => title === "chat.command · model");
  expect(model?.ask.kind === "list" && model.ask.options.map(({ text }) => text)).toEqual(["", "powerful", "mid", "cheap"]);
});

test("a skill question lists the shared skills, and says when the harness does not read the folder of the skill", async () => {
  const note = async (harness: string, skill: SharedSkill) => {
    const { draft } = await draftOf(`[mission]\nharness = "${harness}"\n`);
    const question = walk(draft, skills([home("grilling"), skill]), new Map()).questions.find(({ title }) => title.endsWith(".work_skill"));
    return { options: question?.ask.kind === "list" ? question.ask.options.map(({ label }) => label) : [], notes: question?.notes(skill.name) };
  };
  const repo = { name: "data", path: "/repos/data" as AbsolutePath };
  const inRepo: SharedSkill = { name: "spike" as SkillName, folder: "repo", repo };
  expect((await note("openai", inRepo)).options).toEqual(["no skill", "grilling  ~/.agents/skills", "spike  /repos/data/.agents/skills"]);
  expect((await note("openai", inRepo)).notes).toEqual([]);
  // Claude reads ~/.agents/skills only through a folder of its own, which Lander does not read, so the setup gives a note and no fault.
  expect((await note("claude", home("deslop"))).notes).toEqual([
    "Note: The harness claude reads ~/.agents/skills only through a folder of its own, which Lander does not read.",
    'Check: ls -ld "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills"',
    'Repair: mkdir -p "${CLAUDE_CONFIG_DIR:-$HOME/.claude}" && { test -e "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills" || ln -s ~/.agents/skills "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills"; }',
  ]);
  expect((await note("claude", inRepo)).notes).toEqual([
    "The harness claude does not read /repos/data/.agents/skills, so it does not find the skill spike of harness.claude.work_skill.",
    "Repair: cd '/repos/data' && mkdir -p .claude/skills && ln -s ../../.agents/skills/'spike' .claude/skills/",
  ]);
  expect((await note("flywheel", home("deslop"))).notes).toEqual([]);
  expect((await note("flywheel", inRepo)).notes).toEqual([
    "The harness flywheel does not read /repos/data/.agents/skills, so it does not find the skill spike of harness.flywheel.work_skill.",
    "Repair: cd '/repos/data' && mkdir -p .flywheel/skills && ln -s ../../.agents/skills/'spike' .flywheel/skills/",
  ]);
});

/** Presses each key, with a text input that adds each character. */
function press(setup: Setup, ...names: string[]): Setup {
  return names.reduce((current, name) => {
    const pressed = pressSetup(current, name, (text) => (name.length === 1 ? text + name : text));
    if (pressed.kind !== "setup") throw new Error(`The key ${name} gave ${pressed.kind}.`);
    return pressed.setup;
  }, setup);
}

test("j and k move, enter selects, left goes back to the question before, and esc stops with no write", async () => {
  const { draft } = await draftOf("");
  const start = withFact(startSetup(draft), { kind: "skills" }, { kind: "ready", value: [] });
  expect(questionOf(start)?.title).toBe("mission.harness");
  const lines = (setup: Setup) => setupLines(setup, "/home/config.toml", 60, 8).map((line) => line.parts.map(({ text }) => text).join("").trimEnd());
  expect(lines(start)).toEqual([
    `── Setup · 1 of 24 · mission.harness ${"─".repeat(23)}`,
    "The harness that runs each mission in its Rex tab.",
    "▸ ● flywheel",
    "    claude",
    "    openai",
    "",
    "",
    "",
  ]);
  const claude = press(start, "j", "return");
  expect(questionOf(claude)?.title).toBe("harness.claude.command");
  expect(lines(claude)[0]).toStartWith("── Setup · 2 of 28 · harness.claude.command");
  const back = press(claude, "left");
  expect(questionOf(back)?.title).toBe("mission.harness");
  expect(back.input.cursor).toBe(1);
  expect(pressSetup(back, "escape", (text) => text)).toEqual({ kind: "stop" });
});

test("enter on an empty input keeps the current value, and enter takes a typed text only after the check of the loader passes", async () => {
  const { draft, repo } = await draftOf('[[repos]]\npath = "<repo>"\n');
  const answers = new Map(walk(draft, skills([]), new Map()).questions.slice(0, 12).map(({ id, answer }) => [id, answer]));
  const atFolder: Setup = { ...startSetup(draft), facts: skills([]), answers, at: 12 };
  expect(questionOf(atFolder)?.title).toBe("repos[0].path");
  expect(questionOf(press(atFolder, "return"))?.title).toBe("repos[0].github");
  const typed = press(atFolder, "/", "x");
  expect(questionOf(press(typed, "return"))?.title).toBe("repos[0].path");
  const refused = withCheck(typed, "/x", "/x is not a folder.");
  expect(questionOf(press(refused, "return"))?.title).toBe("repos[0].path");
  const passed = withCheck({ ...typed, input: { ...typed.input, text: repo } }, repo, undefined);
  expect(questionOf(press(passed, "return"))?.title).toBe("repos[0].github");
});

test("after the last question the setup shows each change and asks for a yes, and y gives the texts to write", async () => {
  const { draft } = await draftOf("# my settings\n[chat]\nheight_percent = 40\n");
  const answers = new Map([["mission.harness", "openai"], ["chat.height_percent", "60"], ["gates.merge", "ask"]]);
  const { questions } = walk(draft, skills([]), answers);
  const end: Setup = { ...startSetup(draft), facts: skills([]), answers, at: questions.length };
  expect(setupLines(end, "/home/config.toml", 80, 6).map((line) => line.parts.map(({ text }) => text).join("").trimEnd())).toEqual([
    `── Setup · the changes ${"─".repeat(57)}`,
    "mission.harness: flywheel (default) -> openai",
    "chat.height_percent: 40 -> 60",
    "gates.merge: auto (default) -> ask",
    "",
    "",
  ]);
  expect(pressSetup(end, "y", (text) => text)).toEqual({ kind: "write", texts: new Map([["mission.harness", "openai"], ["chat.height_percent", "60"], ["gates.merge", "ask"]]) });
});
