import { expect, test } from "bun:test";
import { scratchFolder } from "../scratch.ts";
import { openScreen } from "./screen.ts";
import { until } from "./telemetry-home.ts";

const emptyBoard = (lines: string[]) => lines[3]?.includes("No Repos yet.") === true;

test("the board prints each alert of telemetry as OSC 777, with a space for each control character and each ; of its text, cuts a body that does not fit, and its screen stays the same", async () => {
  await using screen = await openScreen(scratchFolder("lander-home-"));
  const before = await screen.waitFor(emptyBoard);
  // The text of a harness can hold any character, also an escape sequence that would set the title of the tab.
  screen.alert({ title: "Lander: agent 1; needs\tyou", message: "#14; asks\x07 for \x1b]0;evil\x07 a permission." });
  const printed = await until(() => screen.notifications()[0], "the board prints the alert");
  expect(printed).toBe("notify;Lander: agent 1  needs you;#14  asks  for  ]0 evil  a permission.");
  // A request of `lander start --repo` can be as long as the user writes it, and OpenTUI prints no alert that does not fit its packet.
  screen.alert({ title: "Lander: agent 2 needs you", message: `#15 ${"é".repeat(2500)}` });
  const cut = await until(() => screen.notifications()[1], "the board prints the long alert");
  expect(cut).toBe(`notify;Lander: agent 2 needs you;#15 ${"é".repeat(1984)}…`);
  expect(screen.lines()).toEqual(before);
}, 30_000);
