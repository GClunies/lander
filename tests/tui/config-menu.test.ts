import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openScreen } from "./screen.ts";

const repo = join(import.meta.dir, "..", "..");
const cols = 100;
const rows = 30;
const trimmed = (l: string[]) => l.map((line) => line.trimEnd());

const config = `# My settings
[chat]
height_percent = 40 # a taller chat

[[repos]]
path = "~/repo"
`;

/** A home folder with `config.toml` and one Repo. The Repo path starts with `~/`, so it is in this home folder. */
async function seededHome() {
  const home = await mkdtemp(join(tmpdir(), "lander-home-"));
  const configFile = join(home, ".config", "lander", "config.toml");
  const landerFile = join(home, "repo", ".lander.toml");
  await Bun.write(configFile, config);
  await Bun.write(landerFile, "rungs = []\n");
  return { home, config: () => Bun.file(configFile).text(), lander: () => Bun.file(landerFile).text() };
}

const skills = (harness: string) =>
  ["plan", "work", "qa", "review", "writing"].map((name) => `  │   ${`harness.${harness}.${name}_skill`.padEnd(30)}  default`);

/** The popup of the menu with each key of config.toml, and the form of the selected key. */
const menu = (values: { harness: string; height: string; selected: number; form: string }) =>
  [
    "  ╭─ Config ─────────────────────────────────────────────────────────────────────────────────────╮",
    ...[
      `mission.harness                 ${values.harness}`,
      "chat.harness                    default",
      `chat.height_percent             ${values.height}`,
    ].map((line, at) => `  │ ${at === values.selected ? "▸" : " "} ${line}`),
    ...skills("flywheel"),
    ...skills("claude"),
    ...skills("openai"),
    "  │   review_queue.enabled            true · default",
    "  │   review_queue.only_matching      false · default",
    "  │   review_queue.rules              [] · default",
    '  │   repos                           [{ path = "~/repo" }]',
    "  │",
    `  │ ${values.form}`,
    "  ╰──────────────────────────────────────────────────────────────────────────────────────────────╯",
  ].map((line) => (line.startsWith("  │") ? `${line.padEnd(97)}│` : line));

test(
  ", opens the config menu, a bad value writes nothing, and a good change writes config.toml with its comments",
  async () => {
    const files = await seededHome();
    await using screen = openScreen(files.home, cols, rows);
    await screen.waitFor((l) => l[rows - 1]?.includes("q quit") === true);

    screen.press(",");
    const opened = trimmed(await screen.waitFor((l) => l[26]?.includes("╰") === true));
    expect(opened.slice(1, 27)).toEqual(menu({ harness: "flywheel · default", height: "40", selected: 0, form: 'one of "flywheel", "claude", "openai"' }));
    expect(opened[rows - 1]).toBe("j k move · enter change · esc close");

    screen.press("jj\r");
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
    const saved = trimmed(await screen.waitFor((l) => l[4]?.includes("55") === true));
    expect(saved.slice(1, 27)).toEqual(menu({ harness: "flywheel · default", height: "55", selected: 2, form: "an integer from 10 to 90" }));
    expect(await files.config()).toBe(config.replace("40", "55"));

    screen.press("kk\r");
    const list = trimmed(await screen.waitFor((l) => l[1]?.includes("Config › mission.harness") === true));
    expect(list.slice(2, 5).map((line) => line.slice(0, -1).trimEnd())).toEqual(["  │ ▸ ● flywheel", "  │     claude", "  │     openai"]);
    screen.press("j\r");
    await screen.waitFor((l) => l[2]?.includes("mission.harness                 claude") === true);
    expect(await files.config()).toBe(`${config.replace("40", "55")}\n[mission]\nharness = "claude"\n`);

    screen.press("\x1b");
    await screen.waitFor((l) => l[1]?.includes("No Repos yet.") === true && l[rows - 1]?.startsWith("enter open") === true);
    screen.press(",");
    const reopened = trimmed(await screen.waitFor((l) => l[26]?.includes("╰") === true));
    expect(reopened.slice(1, 27)).toEqual(menu({ harness: "claude", height: "55", selected: 0, form: 'one of "flywheel", "claude", "openai"' }));
    expect(await files.lander()).toBe("rungs = []\n");
  },
  { timeout: 30_000 },
);

test(
  "a new key in the definition shows in the menu with no change to the menu",
  async () => {
    const copy = await mkdtemp(join(tmpdir(), "lander-copy-"));
    await Bun.$`cp -R src scripts package.json tsconfig.json ${copy}`.cwd(repo);
    await Bun.$`ln -s ${join(repo, "node_modules")} ${join(copy, "node_modules")}`;
    const definition = join(copy, "src", "core", "config", "user-file.ts");
    const anchor = "export const userFile = table({\n";
    const source = await Bun.file(definition).text();
    expect(source).toContain(anchor);
    await Bun.write(definition, source.replace(anchor, `${anchor}  notifications: table({ channel: optional(text('a channel, for example "slack"')) }),\n`));
    await Bun.$`bun scripts/build.ts`.cwd(copy).quiet();

    const files = await seededHome();
    await using screen = openScreen(files.home, cols, rows, [], join(copy, "dist", "lander"));
    await screen.waitFor((l) => l[rows - 1]?.includes("q quit") === true);
    screen.press(",");
    const opened = trimmed(await screen.waitFor((l) => l[2]?.includes("notifications.channel") === true));
    expect(opened[2]).toBe(`  │ ▸ ${"notifications.channel".padEnd(30)}  default`.padEnd(97) + "│");
    expect(opened[3]).toStartWith("  │   mission.harness");
  },
  { timeout: 60_000 },
);
