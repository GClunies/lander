import { expect, test } from "bun:test";
import { join } from "node:path";
import { buildBinary, copyOfSources, openScreen } from "../screen.ts";
import { scratchFolder } from "../../scratch.ts";

const cols = 100;
const rows = 30;
const trimmed = (l: string[]) => l.map((line) => line.trimEnd());
/** The rule on the last line of the board, with the key hints at the right. */
const rule = (hints: string) => ` ${"─".repeat(cols - 6 - hints.length)} ${hints} ──`;

const config = `# My settings
[mission]
max_auto_missions = 4 # a few auto missions

[[repos]]
path = "~/repo"
`;

/**
 * A home folder with `config.toml` and one Repo. The Repo path starts with `~/`, so it is in this home folder. The screen has a quiet
 * telemetry, so no poll writes the row of the Repo, and the board stays at "No Repos yet." for each step of the test.
 */
async function seededHome() {
  const home = scratchFolder("lander-home-");
  const configFile = join(home, ".config", "lander", "config.toml");
  const landerFile = join(home, "repo", ".lander.toml");
  await Bun.write(configFile, config);
  await Bun.write(landerFile, "rungs = []\n");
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

/**
 * The popup of the menu with the first page of the keys of config.toml, and the form of the selected key. The popup covers the list
 * from the line under the header to the line above the rule, so a page holds 22 keys.
 */
const menu = (values: { harness: string; missions: string; selected: number; form: string }) =>
  [
    top,
    ...[
      row("mission.harness", values.harness),
      row("mission.auto_resume", "true · default"),
      row("mission.auto_start_label", "default"),
      row("mission.max_auto_missions", values.missions),
      ...harness("flywheel", "flywheel"),
      ...harness("claude", "claude"),
      ...harness("openai", "codex"),
    ].map((line, at) => `  │ ${at === values.selected ? "›" : " "} ${line}`),
    "  │",
    `  │ ${values.form}`,
    bottom,
  ].map(border);
/** The lines of the popup on the screen, from the line under the header. */
const popup = { from: 3, to: rows - 1 };

/** The second page of the menu, with the selection on its fifth key. */
const secondPage = [
  top,
  ...[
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
    row("theme", "lander · default"),
  ].map((line, at) => `  │ ${at === 4 ? "›" : " "} ${line}`),
  "  │",
  '  │ one of "ask", "auto"',
  bottom,
].map(border);

test(
  ", opens the config menu, a bad value writes nothing, and a good change writes config.toml with its comments",
  async () => {
    const files = await seededHome();
    await using screen = await openScreen(files.home, { cols, rows });
    await screen.waitFor((l) => l[rows - 1]?.includes("q quit") === true);

    screen.press(",");
    const opened = trimmed(await screen.waitFor((l) => l[popup.to - 1]?.includes("╰") === true));
    expect(opened.slice(popup.from, popup.to)).toEqual(menu({ harness: "flywheel · default", missions: "4", selected: 0, form: 'one of "flywheel", "claude", "openai"' }));
    // The line of the stage chips and the rule show around the popup.
    expect(opened[1]).toBe(" 0 Issues");
    expect(opened[rows - 1]).toBe(rule("j k move  enter change  esc close"));

    screen.press("jjj\r");
    const input = trimmed(await screen.waitFor((l) => l[popup.from]?.includes("Config › mission.max_auto_missions") === true));
    expect(input.slice(popup.from + 1, popup.from + 4)).toEqual(["  │ 4▏", "  │", "  │ an integer from 1 to 100"].map((line) => `${line.padEnd(97)}│`));
    expect(input[rows - 1]).toBe(rule("enter save  esc back"));

    screen.press("\x7f120\r");
    const bad = trimmed(await screen.waitFor((l) => l.some((line) => line.includes("mission.max_auto_missions must be an integer"))));
    // The error of the loader is in the lines between the form and the border, broken to the width of the menu.
    const error = bad.slice(popup.from + 4, bad.findIndex((line) => line.includes("╰"))).map((line) => line.slice(4, -1));
    const message = `${join(files.home, ".config", "lander", "config.toml")}: mission.max_auto_missions must be an integer from 1 to 100.`;
    expect(error.join("").replaceAll(" ", "")).toBe(message.replaceAll(" ", ""));
    expect(await files.config()).toBe(config);

    screen.press("\x7f\x7f\x7f5\r");
    const saved = trimmed(await screen.waitFor((l) => l[popup.from + 4]?.includes("mission.max_auto_missions       5") === true));
    expect(saved.slice(popup.from, popup.to)).toEqual(menu({ harness: "flywheel · default", missions: "5", selected: 3, form: "an integer from 1 to 100" }));
    expect(await files.config()).toBe(config.replace("= 4", "= 5"));

    screen.press("kkk\r");
    const list = trimmed(await screen.waitFor((l) => l[popup.from]?.includes("Config › mission.harness") === true));
    expect(list.slice(popup.from + 1, popup.from + 4).map((line) => line.slice(0, -1).trimEnd())).toEqual(["  │ › ● flywheel", "  │     claude", "  │     openai"]);
    screen.press("j\r");
    await screen.waitFor((l) => l[popup.from + 1]?.includes("mission.harness                 claude") === true);
    expect(await files.config()).toBe(`# My settings\n[mission]\nmax_auto_missions = 5 # a few auto missions\nharness = "claude"\n\n[[repos]]\npath = "~/repo"\n`);

    screen.press("\x1b");
    await screen.waitFor((l) => l[3]?.includes("No Repos yet.") === true && l[rows - 1]?.includes("enter open") === true);
    screen.press(",");
    const reopened = trimmed(await screen.waitFor((l) => l[popup.to - 1]?.includes("╰") === true));
    expect(reopened.slice(popup.from, popup.to)).toEqual(menu({ harness: "claude", missions: "5", selected: 0, form: 'one of "flywheel", "claude", "openai"' }));

    screen.press("j".repeat(26));
    const second = trimmed(await screen.waitFor((l) => l[popup.from + 1]?.includes("notifications.channel") === true && l[popup.from + secondPage.length - 1]?.includes("╰") === true));
    expect(second.slice(popup.from, popup.from + secondPage.length)).toEqual(secondPage);
    expect(await files.lander()).toBe("rungs = []\n");
  },
  { timeout: 30_000 },
);

test(
  "a new key in the definition shows in the menu with no change to the menu",
  async () => {
    const copy = await copyOfSources();
    const definition = join(copy, "src", "core", "config", "user-file.ts");
    const anchor = "export const userFile = table({\n";
    const source = await Bun.file(definition).text();
    expect(source).toContain(anchor);
    await Bun.write(definition, source.replace(anchor, `${anchor}  sounds: table({ bell: optional(text('a sound, for example "glass"')) }),\n`));
    const { errors, binary } = await buildBinary(copy);
    expect(errors).toBe("");

    const files = await seededHome();
    await using screen = await openScreen(files.home, { cols, rows, binary });
    await screen.waitFor((l) => l[rows - 1]?.includes("q quit") === true);
    screen.press(",");
    const opened = trimmed(await screen.waitFor((l) => l[popup.from + 1]?.includes("sounds.bell") === true));
    expect(opened[popup.from + 1]).toBe(`  │ › ${"sounds.bell".padEnd(30)}  default`.padEnd(97) + "│");
    expect(opened[popup.from + 2]).toStartWith("  │   mission.harness");
  },
  { timeout: 60_000 },
);
