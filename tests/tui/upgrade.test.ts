import { expect, test } from "bun:test";
import { appendFileSync, copyFileSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fakeReleaseServer, sha256 } from "../telemetry/process/fake-release.ts";
import { scratchFolder } from "../scratch.ts";
import { buildBinary, buildOf, copyOfSources, openScreen, telemetryOf } from "./screen.ts";

const lander = join(import.meta.dir, "..", "..", "dist", "lander");
const offer = "Lander 0.3.0 is out, with 4 merged PRs. Press u to upgrade.";
const has = (text: string) => (lines: string[]) => lines.some((line) => line.includes(text));

/** A copy of the built binary in a new folder, as a user installs it, so the upgrade replaces the copy and not `dist/lander`. */
function installedCopy(): string {
  const path = join(scratchFolder("lander-bin-"), "lander");
  copyFileSync(lander, path);
  return path;
}

/** The binary of release 0.3.0: the code of this repo with one more comment, so it has another build, and the version 0.3.0. */
async function nextRelease(): Promise<string> {
  const copy = await copyOfSources();
  appendFileSync(join(copy, "src", "cli", "main.ts"), "\n// The next release.\n");
  const { exitCode, errors, binary } = await buildBinary(copy, ["--version", "0.3.0"]);
  if (exitCode !== 0) throw new Error(errors);
  return binary;
}

test("the header names a newer release that telemetry tells, and u installs it, and the board of the new build comes back in the same pane with the same process ID, and restarts telemetry of the old build once", async () => {
  const home = scratchFolder("lander-home-");
  const installed = installedCopy();
  const next = await nextRelease();
  const { release } = fakeReleaseServer("0.3.0", readFileSync(next));
  await using screen = await openScreen(home, { binary: installed, release: { ...release, pullRequests: 4 } });
  await screen.waitFor(has(offer));
  const pid = screen.board.pid;
  screen.press("u");
  // The new board finds the quiet telemetry of the old build, stops it, and starts telemetry of its own build.
  const after = await screen.waitFor((lines) => !has(offer)(lines) && !has("Downloading")(lines) && has("telemetry live")(lines) && has("No Repos yet.")(lines), 30_000);
  try {
    expect(after.some((line) => line.includes("Lander 0.3.0 is out"))).toBe(false);
    // The process that the pane started still runs: execve kept its process ID.
    expect({ pid: screen.board.pid, exitCode: screen.board.exitCode, alive: process.kill(pid, 0) }).toEqual({ pid, exitCode: null, alive: true });
    expect(sha256(readFileSync(installed))).toBe(sha256(readFileSync(next)));
    expect(Bun.spawnSync([installed, "--version"]).stdout.toString()).toBe("0.3.0\n");
    expect(telemetryOf(home, "status", installed).stdout).toContain(await buildOf(next));
    // The new board stopped the telemetry of the old build one time, and started its own telemetry one time.
    const log = join(home, ".local", "share", "lander", "telemetry.log");
    const starts = () => readFileSync(log, "utf8").split("\n").filter((line) => line.startsWith("Telemetry runs"));
    for (const end = Date.now() + 5000; starts().length === 0 && Date.now() < end; ) await Bun.sleep(100);
    expect(starts()).toEqual(["Telemetry runs. It polls the Issues and PRs of GitHub and Linear every 30 seconds, and the review queue and the options every 5 minutes."]);
  } finally {
    await screen.end();
    telemetryOf(home, "stop", installed);
  }
  // No board runs to start telemetry again, so none outlives the test.
  await Bun.sleep(1000);
  expect(telemetryOf(home, "status", installed).exitCode).toBe(1);
}, 120_000);

test("u with a checksum that does not match shows one line in the header in place of the offer, leaves the installed binary byte for byte as it was, and the board keeps running", async () => {
  const home = scratchFolder("lander-home-");
  const installed = installedCopy();
  const before = sha256(readFileSync(installed));
  const { release } = fakeReleaseServer("0.3.0", "not the binary", `${sha256("other bytes")}  lander-darwin-arm64\n`);
  await using screen = await openScreen(home, { binary: installed, release: { ...release, pullRequests: 4 } });
  await screen.waitFor(has(offer));
  screen.press("u");
  const failure = "Lander 0.3.0 did not install: its checksum does not match. The installed";
  const lines = await screen.waitFor(has(failure));
  expect(lines.filter((line) => line.includes("did not install"))).toHaveLength(1);
  expect(lines.some((line) => line.includes(offer))).toBe(false);
  expect(sha256(readFileSync(installed))).toBe(before);
  expect(screen.board.exitCode).toBeNull();
  // The failure stays in the header with the filter open, where the last line shows the keys of the filter.
  screen.press("/");
  await screen.waitFor(has("enter keep"));
  expect(screen.lines().filter((line) => line.includes(failure))).toHaveLength(1);
}, 60_000);

test("q while u downloads the release quits the board in time, stops the download, and leaves the installed binary as it was", async () => {
  const home = scratchFolder("lander-home-");
  const installed = installedCopy();
  const before = sha256(readFileSync(installed));
  const held = Promise.withResolvers<void>();
  const { release } = fakeReleaseServer("0.3.0", "#!/bin/sh\necho 0.3.0\n", undefined, held.promise);
  await using screen = await openScreen(home, { binary: installed, release: { ...release, pullRequests: 4 } });
  await screen.waitFor(has(offer));
  screen.press("u");
  await screen.waitFor(has("Downloading Lander 0.3.0…"));
  screen.press("q");
  const quit = await Promise.race([screen.board.exited.then(() => "exited"), Bun.sleep(2000).then(() => "runs")]);
  held.resolve();
  await Bun.sleep(300);
  expect(quit).toBe("exited");
  expect(sha256(readFileSync(installed))).toBe(before);
  expect(readdirSync(dirname(installed))).toEqual(["lander"]);
}, 60_000);

test("with no newer release, the header shows no release line, and u does nothing", async () => {
  const home = scratchFolder("lander-home-");
  await using screen = await openScreen(home);
  await screen.waitFor(has("No Repos yet."));
  screen.press("u");
  await Bun.sleep(300);
  expect(screen.lines().some((line) => line.includes("Lander") && line.includes("is out"))).toBe(false);
  expect(screen.lines().some((line) => line.includes("Downloading"))).toBe(false);
  expect(screen.board.exitCode).toBeNull();
});
