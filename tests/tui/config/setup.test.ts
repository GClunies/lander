import { expect, test } from "bun:test";
import { join } from "node:path";
import { buildBinary, copyOfSources, openScreen } from "../screen.ts";
import { scratchFolder } from "../../scratch.ts";

const cols = 100;
const rows = 30;
/** A line inside the chat box, between its two borders, as the board draws it with no spaces at its end. */
const boxed = (text: string) => ` │ ${text.padEnd(cols - 6)} │`;
/** A border of the chat box with its left and right texts, as the board draws it with no spaces at its end. */
const border = (open: string, left: string, right: string, close: string) => {
  const head = ` ${open}${left === "" ? "" : ` ${left} `}`;
  const end = ` ${right} ─${close}`;
  return `${head}${"─".repeat(cols - 1 - head.length - end.length)}${end}`;
};
/** The lines with no spaces at their end, with no blank line and no blank line of the chat box. */
const trimmed = (lines: string[]) => lines.map((line) => line.trimEnd()).filter((line) => line !== "" && line !== boxed(""));
/** The texts of the lines inside the chat box, joined with spaces. */
const inside = (lines: string[]) =>
  lines
    .filter((line) => line.startsWith(" │ "))
    .map((line) => line.trimEnd().slice(3, -1).trimEnd())
    .join(" ");

/** A scratch home folder with a Repo that has a .lander.toml and a git remote, and a made-up skill in ~/.agents/skills. */
async function scratchHome(config?: string) {
  const home = scratchFolder("lander-setup-home-");
  const data = join(home, "repos", "data");
  await Bun.write(join(data, ".lander.toml"), "rungs = []\n");
  await Bun.$`git init -q ${data}`;
  await Bun.$`git -C ${data} remote add origin https://github.com/acme/data.git`;
  await Bun.write(join(home, ".agents", "skills", "grilling", "SKILL.md"), "---\nname: grilling\ndescription: A made-up skill.\n---\n");
  const configFile = join(home, ".config", "lander", "config.toml");
  if (config !== undefined) await Bun.write(configFile, config);
  return { home, config: () => Bun.file(configFile).text(), exists: () => Bun.file(configFile).exists() };
}

type Screen = Awaited<ReturnType<typeof openScreen>>;

/** The title of the question that the chat box shows, from its top border, for example "mission.harness". */
function titleOf(lines: string[]): string | undefined {
  return /^ ╭ Setup · (?:\d+ of \d+ · )?(.+?) ─/.exec(lines.find((line) => line.startsWith(" ╭ Setup · ")) ?? "")?.[1];
}

/** Presses the keys, and waits until the setup shows the next question. */
async function answer(screen: Screen, keys: string, next: string): Promise<string[]> {
  for (const key of keys) screen.press(key);
  return screen.waitFor((lines) => titleOf(lines) === next);
}

/** Opens the setup from the chat box. */
async function openSetup(screen: Screen): Promise<string[]> {
  await screen.waitFor((l) => l[rows - 1]?.includes("q quit") === true);
  for (const key of "\t/lander-setup\r") screen.press(key);
  return screen.waitFor((l) => titleOf(l) === "mission.harness");
}

const written = `[mission]
harness = "claude"

[chat]
command = "claude --model haiku --permission-mode plan"
height_percent = 40

[[repos]]
path = "~/repos/data"

[gates]
promote_prod = "auto"

[notifications]
quiet_time = "22:00-07:00"

[review_queue]
rules = [ { title = "^fix" } ]

[harness.claude]
command = "claude --model fable"
work_skill = "grilling"
`;

test(
  "a full setup in a scratch home walks the questions, writes config.toml one time after the yes, and the board uses the new values",
  async () => {
    const files = await scratchHome();
    await using screen = await openScreen(files.home, { cols, rows });
    const opened = await screen.waitFor((l) => l[rows - 1]?.includes("q quit") === true);
    // The chat box holds the line that names the setup and the input line, so its top border is on line 26.
    expect(opened.slice(26, 29).map((line) => line.trimEnd())).toEqual([
      border("╭", "Chat", "flywheel · ask only", "╮"),
      boxed("No config.toml yet. Type /lander-setup in the chat box to configure Lander."),
      boxed("› Ask about the planned work…"),
    ]);

    for (const key of "\t/") screen.press(key);
    const listed = await screen.waitFor((l) => l[rows - 4]?.startsWith(" │ /lander-setup") === true);
    expect(trimmed(listed.slice(rows - 4))).toEqual([
      boxed("/lander-setup  configure Lander with a guided set of questions"),
      boxed("/review        start the review of a PR in a new tab: /review <PR>"),
      boxed("› /▏"),
      border("╰", "○ idle", "enter ask  tab back to the board", "╯"),
    ]);
    for (const key of "lander-setup\r") screen.press(key);
    const first = await screen.waitFor((l) => titleOf(l) === "mission.harness");
    // The setup box is 14 lines high, so its list has room.
    expect(first.slice(16).map((line) => line.trimEnd())).toEqual([
      border("╭", "Setup · 1 of 24 · mission.harness", "flywheel · ask only", "╮"),
      ...["The harness that runs each mission in its Rex tab.", "› ● flywheel", "    claude", "    openai", ...Array(8).fill("")].map(boxed),
      border("╰", "", "j k move  enter select  ← back  esc stop", "╯"),
    ]);

    await answer(screen, "j\r", "harness.claude.command");
    await answer(screen, "\r", "harness.claude.command · model");
    await answer(screen, "j\r", "harness.claude.command · permission mode");
    await answer(screen, "\r", "harness.claude.command · effort");
    await answer(screen, "\r", "chat.harness");
    await answer(screen, "\r", "chat.command");
    await answer(screen, "\r", "chat.command · model");
    await answer(screen, "jjjj\r", "chat.command · permission mode");
    const effort = await answer(screen, "jjjjjj\r", "chat.command · effort");
    expect(trimmed(effort.slice(16)).at(-2)).toBe(boxed("The command: claude --model haiku --permission-mode plan"));
    await answer(screen, "\r", "chat.height_percent");
    await answer(screen, "j\r", "harness.claude.plan_skill");
    await answer(screen, "\r", "harness.claude.work_skill");
    screen.press("j");
    const skill = trimmed(await screen.waitFor((l) => l.some((line) => line.startsWith(" │ Repair: "))));
    expect(skill.slice(3, -1)).toEqual([
      border("╭", "Setup · 13 of 28 · harness.claude.work_skill", "flywheel · ask only", "╮"),
      ...[
        "The skill of a mission that executes a payload.",
        "  ● no skill",
        "›   grilling  ~/.agents/skills",
        // Claude reads ~/.agents/skills only through a folder of its own, which Lander does not read, so the setup gives a note and no fault.
        "Note: The harness claude reads ~/.agents/skills only through a folder of its own, which Lander",
        "does not read.",
        'Check: ls -ld "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills"',
        'Repair: mkdir -p "${CLAUDE_CONFIG_DIR:-$HOME/.claude}" && { test -e',
        '"${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills" || ln -s ~/.agents/skills',
        '"${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills"; }',
      ].map(boxed),
    ]);
    await answer(screen, "\r", "harness.claude.qa_skill");
    await answer(screen, "\r", "harness.claude.review_skill");
    await answer(screen, "\r", "harness.claude.writing_skill");
    await answer(screen, "\r", "repos");
    await answer(screen, "j\r", "repos[0].path");
    // A folder with no .lander.toml fails the check, and enter does not take it.
    for (const key of "~/repos") screen.press(key);
    const refused = await screen.waitFor((l) => trimmed(l).join(" ").includes("/repos/.lander.toml does not exist."));
    expect(trimmed(refused).at(-1)).toBe(border("╰", "", "enter save  tab complete  ← back  esc stop", "╯"));
    screen.press("\r");
    for (const key of "/d\t") screen.press(key);
    const folder = trimmed(await screen.waitFor((l) => l.some((line) => line.startsWith(" │ ✓"))));
    expect(folder.slice(3)).toEqual([
      border("╭", "Setup · 18 of 32 · repos[0].path", "flywheel · ask only", "╮"),
      ...["The folder of the Repo, which must have a `.lander.toml`.", "› ~/repos/data/▏", "✓ The check of the loader passes."].map(boxed),
      border("╰", "", "enter save  tab complete  ← back  esc stop", "╯"),
    ]);
    await answer(screen, "\r", "repos[0].github");
    const remotes = trimmed(await screen.waitFor((l) => l.some((line) => line.includes("acme/data"))));
    expect(remotes.slice(5, 7)).toEqual(["    acme/data", "› ● no GitHub repository"].map(boxed));
    await answer(screen, "\r", "repos[0].linear");
    await answer(screen, "\r", "repos");
    await answer(screen, "\r", "gates.merge");
    await answer(screen, "\r", "gates.promote_prod");
    await answer(screen, "j\r", "gates.start_project");
    await answer(screen, "\r", "gates.post_review");
    await answer(screen, "\r", "notifications.channel");
    await answer(screen, "\r", "notifications.quiet_time · from");
    await answer(screen, `${"j".repeat(23)}\r`, "notifications.quiet_time · to");
    await answer(screen, `${"j".repeat(7)}\r`, "mission.auto_resume");
    await answer(screen, "\r", "mission.auto_start_label");
    await answer(screen, "\r", "review_queue.enabled");
    await answer(screen, "\r", "review_queue.only_matching");
    await answer(screen, "\r", "review_queue.rules");
    for (const key of '[{ title = "^fix(" }]') screen.press(key);
    await screen.waitFor((l) => l.some((line) => line.includes("must be a regular expression")));
    for (const key of "\x7f\x7f\x7f\x7f\x7f\" }]") screen.press(key);
    await screen.waitFor((l) => l.some((line) => line.startsWith(" │ ✓")));
    const changes = trimmed(await answer(screen, "\r", "the changes"));
    expect(changes.slice(3)).toEqual([
      border("╭", "Setup · the changes", "flywheel · ask only", "╮"),
      ...[
      "mission.harness: flywheel (default) -> claude",
      "harness.claude.command: claude (default) -> claude --model fable",
      "chat.command: default -> claude --model haiku --permission-mode plan",
      "chat.height_percent: 30 (default) -> 40",
      "harness.claude.work_skill: default -> grilling",
      'repos: [] (default) -> [{ path = "~/repos/data/" }]',
      "gates.promote_prod: ask (default) -> auto",
      "notifications.quiet_time: default -> 22:00-07:00",
      'review_queue.rules: [] (default) -> [{ title = "^fix" }]',
      ].map(boxed),
      border("╰", "", "y write config.toml  ← back  esc stop, and write nothing", "╯"),
    ]);
    expect(await files.exists()).toBe(false);

    screen.press("y");
    const done = trimmed(await screen.waitFor((l) => titleOf(l) === "done" && !l.some((line) => line.includes("runs its checks"))));
    expect(done.slice(3, 5)).toEqual([
      // The chat harness follows the new mission harness, so the board uses the new values with no restart.
      border("╭", "Setup · done", "claude · ask only", "╮"),
      boxed("Lander wrote ~/.config/lander/config.toml. The board and telemetry use the new values."),
    ]);
    // A process answers on the socket of telemetry, so the checks find no fault of telemetry.
    expect(inside(done)).not.toContain("Telemetry does not run.");
    // The note of Claude comes after the faults, and it is not a fault.
    expect(inside(done)).toContain("Note: The harness claude reads ~/.agents/skills only through a folder of its own, which Lander does not read.");
    expect(inside(done)).not.toContain("does not find the skill grilling");
    expect(done.at(-1)).toBe(border("╰", "", "any key close", "╯"));
    expect(await files.config()).toBe(written.replace('"~/repos/data"', '"~/repos/data/"'));

    // The board has the new height of 40 percent with no restart: + makes it 50 percent, 15 of 30 lines, so the next setup box is 15 lines
    // high and not 14, the least height of the setup box, which 30 percent and + would give.
    screen.press("x");
    await screen.waitFor((l) => !l.some((line) => line.startsWith(" ╭ Setup")));
    for (const key of "\t+\t/lander-setup\r") screen.press(key);
    const taller = await screen.waitFor((l) => titleOf(l) === "mission.harness");
    expect(taller.findIndex((line) => line.startsWith(" ╭ Setup"))).toBe(rows - 15);
  },
  { timeout: 60_000 },
);

test(
  "esc stops the setup, and Lander writes nothing",
  async () => {
    const config = "# My settings\n[chat]\nheight_percent = 40 # a taller chat\n";
    const files = await scratchHome(config);
    await using screen = await openScreen(files.home, { cols, rows });
    await openSetup(screen);
    await answer(screen, "jj\r", "harness.openai.command");
    await answer(screen, "\r", "harness.openai.command · model");
    screen.press("\x1b");
    const closed = await screen.waitFor((l) => !l.some((line) => line.startsWith(" ╭ Setup")) && l.some((line) => line.startsWith(" ╭ Chat")));
    expect(closed[rows - 1]?.trimEnd()).toBe(border("╰", "○ idle", "enter ask  tab back to the board", "╯"));
    expect(await files.config()).toBe(config);
  },
  { timeout: 30_000 },
);

test(
  "a new value of a key with fixed values shows as an option, with no change to the setup",
  async () => {
    const copy = await copyOfSources();
    const definition = join(copy, "src", "core", "config", "user-file.ts");
    const anchor = 'channel: withDefault(choice(["macos", "none"]), "macos"),';
    const source = await Bun.file(definition).text();
    expect(source).toContain(anchor);
    await Bun.write(definition, source.replace(anchor, 'channel: withDefault(choice(["macos", "none", "slack"]), "macos"),'));
    const { errors, binary } = await buildBinary(copy);
    expect(errors).toBe("");

    const files = await scratchHome();
    await using screen = await openScreen(files.home, { cols, rows, binary });
    await openSetup(screen);
    for (let title = "mission.harness"; title !== "notifications.channel"; ) {
      screen.press("\r");
      const shown = titleOf(await screen.waitFor((l) => titleOf(l) !== title));
      title = shown ?? title;
    }
    const channel = trimmed(screen.lines());
    expect(channel.slice(4, 8)).toEqual(["Where Lander sends a notification when a mission stops.", "› ● macos", "    none", "    slack"].map(boxed));
  },
  { timeout: 60_000 },
);
