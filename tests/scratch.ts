import { afterAll, afterEach, beforeEach, onTestFinished } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

/** Makes a new folder in `parent`, by default the temp folder, and removes it when the test that calls this ends, also when the test fails. */
export function scratchFolder(prefix: string, parent = tmpdir()): string {
  const folder = mkdtempSync(join(parent, prefix));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/**
 * Gives the run a new temp root in /tmp, because the path of a Unix socket has at most 104 bytes on macOS. Each test gets a new temp folder
 * in the root through TMPDIR, so the files of each process that the test starts with its environment go when the test ends. The root holds
 * no file at the start of the run, and the run fails if the root holds a file at its end. The check counts files and not folders, because a
 * program that wraps git can make an empty folder again after its test ends. The end of the run removes the root. The preload of the test
 * suites calls this.
 */
export function scratchRoot(): void {
  const root = mkdtempSync("/tmp/lander-");
  process.env.TMPDIR = root;
  beforeEach(() => {
    process.env.TMPDIR = scratchFolder("test-");
  });
  afterEach(() => {
    process.env.TMPDIR = root;
  });
  afterAll(() => {
    const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => !entry.isDirectory());
    rmSync(root, { recursive: true, force: true });
    const paths = files.map((file) => relative(root, join(file.parentPath, file.name)));
    if (paths.length > 0) throw new Error(`The run left files in its temp root ${root}: ${paths.join(", ")}`);
  });
}
