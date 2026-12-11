import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openScreen, quietTelemetry } from "../screen.ts";

const repo = join(import.meta.dir, "..", "..", "..");
const cols = 100;
const rows = 30;
const trimmed = (l: string[]) => l.map((line) => line.trimEnd());

const config = `# My settings
[chat]
height_percent = 40 # a taller chat

[[repos]]
path = "~/repo"
`;

/**
 * A home folder with `config.toml` and one Repo. The Repo path starts with `~/`, so it is in this home folder. Telemetry writes the row of
 * the Repo at its first poll, so a quiet telemetry keeps the board at "No Repos yet." for each step of the test.
 */
async function seededHome() {
  const home = await mkdtemp(join(tmpdir(), "lander-home-"));
  const configFile = join(home, ".config", "lander", "config.toml");
  const landerFile = join(home, "repo", ".lander.toml");
  await Bun.write(configFile, config);
  await Bun.write(landerFile, "rungs = []\n");
  await quietTelemetry(home);
  return { home, config: () => Bun.file(configFile).text(), lander: () => Bun.file(landerFile).text() };
}

const row = (key: string, value: string) => `${key.padEnd(30)}  ${value}`;
const harness = (name: string, command: string) => [
  row(`harness.${name}.command`, `${command} · default`),
  ...["plan", "work", "qa", "review", "writing"].map((skill) => row(`harness.${name}.${skill}_skill`, "default")),
];
const border = (line: string) => (line.startsWith("  │") ? `${line.padEnd(97)}│` : line);
const top = "  ╭─ Config ─────────────────────────────────────────────────────────────────────────────────────╮";
const bottom = "  ╰──────────────────────────────────────────────────────────────────────────────────────────────╯";

/** The popup of the menu with the first page of the keys of config.toml, and the form of the selected key. The rule of the chat box, 40 percent of 30 lines high, shows at each side of line 17. */
const menu = (values: { harness: string; height: string; selected: number; form: string }) =>
  [
    top,
    ...[
      row("mission.harness", values.harness),
      row("mission.auto_resume", "true · default"),
      row("mission.auto_start_label", "default"),
      row("mission.max_auto_missions", "default"),
      row("chat.harness", "default"),
      row("chat.command", "default"),
      row("chat.height_percent", values.height),
      ...harness("flywheel", "flywheel"),
      ...harness("claude", "claude"),
      ...harness("openai", "codex").slice(0, 5),
    ].map((line, at) => `  │ ${at === values.selected ? "▸" : " "} ${line}`),
    "  │",
    `  │ ${values.form}`,
    bottom,
  ]
    .map(border)
    .map((line, at) => (at === 16 ? `──${line.slice(2)}──` : line));

/** The second page of the menu, with the selection on its first key. */
const secondPage = [
  top,
  ...[
    row("harness.openai.writing_skill", "default"),
    row("notifications.channel", "macos · default"),
    row("notifications.quiet_time", "default"),
    row("gates.merge", "auto · default"),
    row("gates.promote_prod", "ask · default"),
    row("gates.start_project", "ask · default"),
    row("gates.post_review", "ask · default"),
    row("review_queue.enabled", "true · default"),
    row("review_queue.only_matching", "false · default"),
    row("review_queue.rules", "[] · default"),
    row("repos", '[{ path = "~/repo" }]'),
  ].map((line, at) => `  │ ${at === 0 ? "▸" : " "} ${line}`),
  "  │",
  '  │ the name of a skill, for example "grilling"',
  bottom,
].map(border);

test(
  ", opens the config menu, a bad value writes nothing, and a good change writes config.toml with its comments",
  async () => {
    const files = await seededHome();
    await using screen = openScreen(files.home, cols, rows);
    await screen.waitFor((l) => l[rows - 1]?.includes("q quit") === true);

    screen.press(",");
    const opened = trimmed(await screen.waitFor((l) => l[28]?.includes("╰") === true));
    expect(opened.slice(1, 29)).toEqual(menu({ harness: "flywheel · default", height: "40", selected: 0, form: 'one of "flywheel", "claude", "openai"' }));
    expect(opened[rows - 1]).toBe("j k move · enter change · esc close");

    screen.press("jjjjjj\r");
    const input = trimmed(await screen.waitFor((l) => l[1]?.includes("Config › chat.height_percent") === true));
    expect(input.slice(2, 5)).toEqual(["  │ 40▏", "  │", "  │ an integer from 10 to 90"].map((line) => `${line.padEnd(97)}│`));
    expect(input[rows - 1]).toBe("enter save · esc back");

    screen.press("\x7f\x7f120\r");
    const bad = trimmed(await screen.waitFor((l) => l.some((line) => line.includes("chat.height_percent must be an integer from 10 to 90."))));
    // The error of the loader is in the lines between the form and the border, broken to the width of the menu.
    const error = bad.slice(5, bad.findIndex((line) => line.includes("╰"))).map((line) => line.slice(4, -1));
    const message = `${join(files.home, ".config", "lander", "config.toml")}: chat.height_percent must be an integer from 10 to 90.`;
    expect(error.join("").replaceAll(" ", "")).toBe(message.replaceAll(" ", ""));
    expect(await files.config()).toBe(config);

    screen.press("\x7f\x7f\x7f55\r");
    const saved = trimmed(await screen.waitFor((l) => l[8]?.includes("55") === true));
    expect(saved.slice(1, 29)).toEqual(menu({ harness: "flywheel · default", height: "55", selected: 6, form: "an integer from 10 to 90" }));
    expect(await files.config()).toBe(config.replace("40", "55"));

    screen.press("kkkkkk\r");
    const list = trimmed(await screen.waitFor((l) => l[1]?.includes("Config › mission.harness") === true));
    expect(list.slice(2, 5).map((line) => line.slice(0, -1).trimEnd())).toEqual(["  │ ▸ ● flywheel", "  │     claude", "  │     openai"]);
    screen.press("j\r");
    await screen.waitFor((l) => l[2]?.includes("mission.harness                 claude") === true);
    expect(await files.config()).toBe(`${config.replace("40", "55")}\n[mission]\nharness = "claude"\n`);

    screen.press("\x1b");
    await screen.waitFor((l) => l[1]?.includes("No Repos yet.") === true && l[rows - 1]?.startsWith("enter open") === true);
    screen.press(",");
    const reopened = trimmed(await screen.waitFor((l) => l[28]?.includes("╰") === true));
    expect(reopened.slice(1, 29)).toEqual(menu({ harness: "claude", height: "55", selected: 0, form: 'one of "flywheel", "claude", "openai"' }));

    screen.press("j".repeat(24));
    const second = trimmed(await screen.waitFor((l) => l[2]?.includes("harness.openai.writing_skill") === true && l[15]?.includes("╰") === true));
    expect(second.slice(1, 16)).toEqual(secondPage);
    expect(await files.lander()).toBe("rungs = []\n");
  },
  { timeout: 30_000 },
);

test(
  "a new key in the definition shows in the menu with no change to the menu",
  async () => {
    const copy = await mkdtemp(join(tmpdir(), "lander-copy-"));
    await Bun.$`cp -R src scripts skills package.json tsconfig.json ${copy}`.cwd(repo);
    await Bun.$`ln -s ${join(repo, "node_modules")} ${join(copy, "node_modules")}`;
    const definition = join(copy, "src", "core", "config", "user-file.ts");
    const anchor = "export const userFile = table({\n";
    const source = await Bun.file(definition).text();
    expect(source).toContain(anchor);
    await Bun.write(definition, source.replace(anchor, `${anchor}  sounds: table({ bell: optional(text('a sound, for example "glass"')) }),\n`));
    await Bun.$`bun scripts/build.ts`.cwd(copy).quiet();

    const files = await seededHome();
    await using screen = openScreen(files.home, cols, rows, [], join(copy, "dist", "lander"));
    await screen.waitFor((l) => l[rows - 1]?.includes("q quit") === true);
    screen.press(",");
    const opened = trimmed(await screen.waitFor((l) => l[2]?.includes("sounds.bell") === true));
    expect(opened[2]).toBe(`  │ ▸ ${"sounds.bell".padEnd(30)}  default`.padEnd(97) + "│");
    expect(opened[3]).toStartWith("  │   mission.harness");
  },
  { timeout: 60_000 },
);
