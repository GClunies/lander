import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openUserDatabase, userDatabaseFile } from "../../../src/core/database.ts";
import { scratchFolder } from "../../scratch.ts";

const lander = join(import.meta.dir, "..", "..", "..", "dist", "lander");

test("lander status on a database of a newer build stops with one line that names both schema versions, and changes nothing in the file", () => {
  const home = scratchFolder("lander-home-");
  const db = openUserDatabase(home);
  const known = db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
  db.exec(`PRAGMA user_version = ${known + 1}`);
  db.close();
  const before = readFileSync(userDatabaseFile(home));
  const result = Bun.spawnSync([lander, "status"], { env: { ...process.env, HOME: home } });
  expect({ exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() }).toEqual({
    exitCode: 1,
    stdout: "",
    stderr: `The database has the schema version ${known + 1}, and this build of Lander knows the schema versions up to ${known}. Run a newer build of Lander.\n`,
  });
  expect(readFileSync(userDatabaseFile(home)).equals(before)).toBe(true);
});
