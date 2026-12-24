import { expect, spyOn, test } from "bun:test";
import { chmodSync, readdirSync, readFileSync, readlinkSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { upgradeCommand } from "../../../src/cli/upgrade.ts";
import { install } from "../../../src/telemetry/process/upgrade.ts";
import { scratchFolder } from "../../scratch.ts";
import { fakeGitHub } from "../fake-github.ts";
import { fakeReleaseServer, sha256 } from "./fake-release.ts";

const oldBinary = "#!/bin/sh\necho 0.2.1\n";
const newBinary = "#!/bin/sh\necho 0.3.0\n";

/** An installed binary of Lander in a new folder. */
function installed() {
  const folder = scratchFolder("lander-bin-");
  const path = join(folder, "lander");
  writeFileSync(path, oldBinary, { mode: 0o755 });
  return { folder, path };
}

/** The error of the install, or undefined when the install worked. */
const failureOf = (installing: Promise<void>) => installing.then(() => undefined).catch((error: Error) => error.message);

test("an install puts the bytes of the release over the installed binary with the mode 0o755, and leaves no temp file", async () => {
  const { release } = fakeReleaseServer("0.3.0", newBinary);
  const { folder, path } = installed();
  chmodSync(path, 0o700);
  await install(release, path);
  expect(readFileSync(path, "utf8")).toBe(newBinary);
  expect(statSync(path).mode & 0o777).toBe(0o755);
  expect(readdirSync(folder)).toEqual(["lander"]);
  expect(Bun.spawnSync([path, "--version"]).stdout.toString()).toBe("0.3.0\n");
});

test.each([
  ["a checksum that does not match", () => fakeReleaseServer("0.3.0", newBinary, `${sha256("other bytes")}  lander-darwin-arm64\n`).release, "its checksum does not match"],
  ["a checksum file with no checksum", () => fakeReleaseServer("0.3.0", newBinary, "Not a checksum\n").release, "/lander-darwin-arm64.sha256 holds no SHA-256 checksum"],
  [
    "a download that gets 404",
    () => {
      const { release } = fakeReleaseServer("0.3.0", newBinary);
      return { ...release, binary: `${release.binary}-gone` };
    },
    "-gone got the HTTP status 404",
  ],
])("%s leaves the installed binary byte for byte as it was, leaves no temp file, and fails with one line", async (_, release, problem) => {
  const { folder, path } = installed();
  const failure = await failureOf(install(release(), path));
  expect(failure).toStartWith("Lander 0.3.0 did not install: ");
  expect(failure).toContain(problem);
  expect(failure).toEndWith(". The installed binary did not change.");
  expect(failure).not.toContain("\n");
  expect(readFileSync(path, "utf8")).toBe(oldBinary);
  expect(readdirSync(folder)).toEqual(["lander"]);
});

test("an install into a folder with no write permission leaves the installed binary as it was, and fails with one line", async () => {
  const { release } = fakeReleaseServer("0.3.0", newBinary);
  const { folder, path } = installed();
  chmodSync(folder, 0o555);
  const failure = await failureOf(install(release, path));
  chmodSync(folder, 0o755);
  expect(failure).toStartWith(`Lander 0.3.0 did not install: the write of ${path} failed: `);
  expect(failure).not.toContain("\n");
  expect(readFileSync(path, "utf8")).toBe(oldBinary);
  expect(readdirSync(folder)).toEqual(["lander"]);
});

test("an install never writes through an entry at its temp path that it did not create, and leaves the entry and the installed binary as they were", async () => {
  const { release } = fakeReleaseServer("0.3.0", newBinary);
  const { folder, path } = installed();
  const outside = join(scratchFolder("lander-outside-"), "outside");
  writeFileSync(outside, "outside");
  const temp = join(folder, `.lander-upgrade-${process.pid}`);
  symlinkSync(outside, temp);
  const failure = await failureOf(install(release, path));
  expect(failure).toStartWith(`Lander 0.3.0 did not install: the write of ${path} failed: `);
  expect(failure).not.toContain("\n");
  expect({ outside: readFileSync(outside, "utf8"), link: readlinkSync(temp), installed: readFileSync(path, "utf8") }).toEqual({ outside: "outside", link: outside, installed: oldBinary });
});

test("an abort during the download stops the install, leaves the installed binary as it was, and leaves no temp file", async () => {
  const held = Promise.withResolvers<void>();
  const { release } = fakeReleaseServer("0.3.0", newBinary, undefined, held.promise);
  const { folder, path } = installed();
  const abort = new AbortController();
  const installing = failureOf(install(release, path, abort.signal));
  await Bun.sleep(100);
  abort.abort();
  const failure = await installing;
  held.resolve();
  expect(failure).toStartWith(`Lander 0.3.0 did not install: the download of ${release.binary} failed: `);
  expect(readFileSync(path, "utf8")).toBe(oldBinary);
  expect(readdirSync(folder)).toEqual(["lander"]);
});

/** Runs `lander upgrade` of the version `current` against a GitHub whose latest release is `latest`, and gives its exit code and its lines. */
async function upgrade(current: string, latest: object, path: string, args: string[] = []) {
  const github = fakeGitHub((request) => (request === "GET /repos/GClunies/lander/releases/latest" ? latest : undefined)).github;
  const out: string[] = [];
  const err: string[] = [];
  const log = spyOn(console, "log").mockImplementation((line: string) => void out.push(line));
  const error = spyOn(console, "error").mockImplementation((line: string) => void err.push(line));
  try {
    return { exitCode: await upgradeCommand(args, current, github, path), out, err };
  } finally {
    log.mockRestore();
    error.mockRestore();
  }
}

test("lander upgrade installs a newer release, and the installed binary then prints the new version", async () => {
  const { latest } = fakeReleaseServer("0.3.0", newBinary);
  const { path } = installed();
  expect(await upgrade("0.2.1", latest, path)).toEqual({ exitCode: 0, out: ["Lander upgraded from 0.2.1 to 0.3.0."], err: [] });
  expect(Bun.spawnSync([path, "--version"]).stdout.toString()).toBe("0.3.0\n");
});

test("lander upgrade of the latest version, or of a newer one, installs nothing and exits with 0", async () => {
  const { latest } = fakeReleaseServer("0.3.0", newBinary);
  const { path } = installed();
  expect(await upgrade("0.3.0", latest, path)).toEqual({ exitCode: 0, out: ["Lander 0.3.0 is the latest version."], err: [] });
  expect(await upgrade("0.4.0", latest, path)).toEqual({ exitCode: 0, out: ["Lander 0.4.0 is the latest version."], err: [] });
  expect(readFileSync(path, "utf8")).toBe(oldBinary);
});

test("lander upgrade with a checksum that does not match prints one line, exits with 1, and leaves the binary as it was", async () => {
  const { latest } = fakeReleaseServer("0.3.0", newBinary, `${sha256("other bytes")}  lander-darwin-arm64\n`);
  const { path } = installed();
  const result = await upgrade("0.2.1", latest, path);
  expect(result).toEqual({ exitCode: 1, out: [], err: ["Lander 0.3.0 did not install: its checksum does not match. The installed binary did not change."] });
  expect(readFileSync(path, "utf8")).toBe(oldBinary);
});

test("lander upgrade whose read of the latest release fails prints the one line of the error and exits with 1", async () => {
  const { path } = installed();
  const { exitCode, out, err } = await upgrade("0.2.1", Response.json({ message: "Server Error" }, { status: 502 }), path);
  expect({ exitCode, out, lines: err.length }).toEqual({ exitCode: 1, out: [], lines: 1 });
  expect(err[0]).toStartWith("GET /repos/GClunies/lander/releases/latest: ");
  expect(readFileSync(path, "utf8")).toBe(oldBinary);
});
