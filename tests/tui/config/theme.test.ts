import { expect, test } from "bun:test";
import { join } from "node:path";
import { openScreen, type TerminalTheme } from "../screen.ts";
import { scratchFolder } from "../../scratch.ts";

const rows = 24;

/** The replies of Rex with its theme Rose Pine Moon, and of two more themes: one dark and the light theme of Rex. */
const roseMoon: TerminalTheme = {
  background: "#232136",
  foreground: "#e0def4",
  palette: ["#393552", "#eb6f92", "#3e8fb0", "#f6c177", "#9ccfd8", "#c4a7e7", "#ea9a97", "#e0def4", "#6e6a86", "#eb6f92", "#3e8fb0", "#f6c177", "#9ccfd8", "#c4a7e7", "#ea9a97", "#e0def4"],
};
const mocha: TerminalTheme = {
  background: "#1e1e2e",
  foreground: "#cdd6f4",
  palette: ["#45475a", "#f38ba8", "#a6e3a1", "#f9e2af", "#89b4fa", "#f5c2e7", "#94e2d5", "#bac2de", "#585b70", "#f38ba8", "#a6e3a1", "#f9e2af", "#89b4fa", "#f5c2e7", "#94e2d5", "#a6adc8"],
};
const rexLight: TerminalTheme = {
  background: "#ffffff",
  foreground: "#1f2328",
  palette: ["#24292f", "#cf222e", "#116329", "#4d2d00", "#0969da", "#8250df", "#1b7c83", "#6e7781", "#57606a", "#a40e26", "#1a7f37", "#633c01", "#218bff", "#a475f9", "#3192aa", "#8c959f"],
};

/** A home folder whose `config.toml` holds the text. */
async function homeWith(config: string) {
  const home = scratchFolder("lander-home-");
  await Bun.write(join(home, ".config", "lander", "config.toml"), config);
  return home;
}

type Screen = Awaited<ReturnType<typeof openScreen>>;

/** The colors that show the theme, with the config menu open: the screen left of the menu, the first key of the menu, and the name in the header. */
function drawn(screen: Screen) {
  return { bg: screen.colorsAt(0, rows / 2).bg, text: screen.colorsAt(6, 4).fg, accent: screen.colorsAt(3, 0).fg };
}

/** Opens the config menu when the board shows. */
async function openMenu(screen: Screen) {
  await screen.waitFor((l) => l[rows - 1]?.includes("q quit") === true);
  screen.press(",");
  await screen.waitFor((l) => l[4]?.includes("› mission.harness") === true);
}

/** The colors that the board draws as soon as they match `colors`, or after `within` milliseconds the colors that it draws then. */
async function drawnWhen(screen: Screen, colors: Partial<ReturnType<typeof drawn>>, within = 10_000) {
  for (const deadline = Date.now() + within; Date.now() < deadline; await Bun.sleep(50)) {
    const now = drawn(screen);
    if (Bun.deepEquals({ ...now, ...colors }, now)) return now;
  }
  return drawn(screen);
}

test(
  'with theme = "system", the board draws the colors of the terminal theme, and follows a switch to another dark theme and to light with no restart',
  async () => {
    let theme = roseMoon;
    let asked = 0;
    await using screen = await openScreen(await homeWith('theme = "system"\n'), {
      rows,
      theme: () => {
        asked = Date.now();
        return theme;
      },
    });
    await openMenu(screen);
    const rose = { bg: "#232136", text: "#e0def4", accent: "#9ccfd8" };
    expect(await drawnWhen(screen, rose)).toEqual(rose);

    // A switch between two dark themes sends no notice, so the board finds it when it asks again.
    theme = mocha;
    const dark = { bg: "#1e1e2e", text: "#cdd6f4", accent: "#89b4fa" };
    expect(await drawnWhen(screen, dark)).toEqual(dark);

    // A switch to light sends the notice of the light mode, and the board draws the light colors at once, long before it asks again
    // 2 seconds after its last ask. So the switch comes 200 ms after the last answer of an ask, and no answer of that ask is light.
    const before = asked;
    while (asked === before || Date.now() - asked < 200) await Bun.sleep(10);
    theme = rexLight;
    screen.press("\x1b[?997;2n");
    const light = { bg: "#ffffff", text: "#1f2328" };
    expect(await drawnWhen(screen, light, 1_000)).toMatchObject(light);
  },
  { timeout: 40_000 },
);

const builtIn = { bg: "#282c34", text: "#d7dae0", accent: "#61afef" };

test("with the theme lander, which is the default, the board draws its built-in colors, whatever the terminal reports", async () => {
  await using screen = await openScreen(await homeWith(""), { rows, theme: () => roseMoon });
  await openMenu(screen);
  // The board with the theme "system" asks the terminal every 2 seconds.
  await Bun.sleep(2_500);
  expect(drawn(screen)).toEqual(builtIn);
}, 20_000);

test('with theme = "system" in a terminal that reports no colors, the board draws its built-in colors', async () => {
  await using screen = await openScreen(await homeWith('theme = "system"\n'), { rows });
  await openMenu(screen);
  await Bun.sleep(2_500);
  expect(drawn(screen)).toEqual(builtIn);
}, 20_000);
