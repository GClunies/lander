import { expect, test } from "bun:test";
import { join } from "node:path";
import { scratchFolder } from "../scratch.ts";
import { openScreen } from "./screen.ts";

const lander = join(import.meta.dir, "..", "..", "dist", "lander");
const emptyBoard = (lines: string[]) => lines[3]?.includes("No Repos yet.") === true;

/** Runs the built binary with the arguments in the home folder, and gives its exit code and its output. */
function run(home: string, args: string[]) {
  const done = Bun.spawnSync([lander, ...args], { env: { ...process.env, HOME: home }, timeout: 10_000 });
  return { exitCode: done.exitCode, stdout: done.stdout.toString(), stderr: done.stderr.toString() };
}

test("while a board runs, a board with another home folder opens, and the commands of the same home folder run", async () => {
  const home = scratchFolder("lander-home-");
  await using screen = await openScreen(home);
  await screen.waitFor(emptyBoard);

  await using other = await openScreen(scratchFolder("lander-home-"));
  await other.waitFor(emptyBoard);

  expect(run(home, ["status"])).toEqual({ exitCode: 0, stdout: "No Repos yet.\n", stderr: "" });
  expect(run(home, ["telemetry", "status"]).exitCode).toBe(0);
  // `lander start` reads the database for the Issue, so it runs and finds no Issue, with no network.
  expect(run(home, ["start", "999"])).toEqual({ exitCode: 1, stdout: "", stderr: "No Issue has the key or the URL 999.\n" });
  expect([screen.board.exitCode, other.board.exitCode]).toEqual([null, null]);
}, 30_000);
