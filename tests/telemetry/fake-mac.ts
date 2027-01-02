import { chmodSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { userConfigFile } from "../../src/core/config/load.ts";
import type { AbsolutePath } from "../../src/core/config/user-file.ts";
import { connectDatabase, userDatabaseFile } from "../../src/core/database.ts";
import type { RexPlaces } from "../../src/harness/rex.ts";
import { build } from "../../src/telemetry/process/build.ts";
import { scratchFolder } from "../scratch.ts";

/** The scripts of the fake programs. A fake gh, linear, and rex exit with 0 only for the arguments that Lander must send. */
export const scripts = {
  signedIn: '[ "$*" = "auth status --active --hostname github.com --no-refresh" ]',
  linearSignedIn: '[ "$*" = "auth token" ] && echo lin_api_fake',
  rexRuns: '[ "$*" = "--autostart=false server status" ]',
  fails: "exit 1",
};

/**
 * A fake Mac in a new folder: a home folder with a `config.toml` that names one Repo and with the writing skill of Lander in
 * `~/.agents/skills`, the Repo with a `.lander.toml` that loads, a PATH folder with a gh that is signed in, a rex whose server runs,
 * and a flywheel that leaves a file if it runs, and a disk with 100 GiB free.
 */
export function fakeMac() {
  const root = scratchFolder("lander-");
  const home = join(root, "home");
  const bin = join(root, "bin");
  const repo = join(root, "repo") as AbsolutePath;
  const ran = join(root, "flywheel-ran");
  const database = userDatabaseFile(home);
  const worktrees = join(home, ".local", "share", "lander", "worktrees");
  /**
   * The environment of the checks of doctor: only the PATH folder and no REX_BIN_DIR find programs, the folder of the Mac apps is empty,
   * and the disk has 100 GiB free.
   */
  const env: RexPlaces & { readonly freeBytes: (folder: string) => Promise<number> } = {
    PATH: bin,
    REX_BIN_DIR: undefined,
    home,
    applications: join(root, "Applications"),
    freeBytes: async () => 100 * 1024 ** 3,
  };
  const write = (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  /** Writes a fake program with the script, by default in the PATH folder. */
  const program = (name: string, script: string, folder = bin) => {
    write(join(folder, name), `#!/bin/sh\n${script}\n`);
    chmodSync(join(folder, name), 0o755);
  };
  program("flywheel", `touch '${ran}'`);
  program("gh", scripts.signedIn);
  program("rex", scripts.rexRuns);
  write(userConfigFile(home), `[[repos]]\npath = "${repo}"\n`);
  write(join(home, ".agents", "skills", "lander-writing", "SKILL.md"), "---\nname: lander-writing\n---\n");
  write(join(repo, ".lander.toml"), "rungs = []\n");
  const listeners: { stop(closeActiveConnections?: boolean): void }[] = [];
  return {
    root,
    home,
    bin,
    repo,
    ran,
    database,
    env,
    /** The worktrees folder of the agents in the data folder. */
    worktrees,
    /** The note of `lander doctor` on the fake Mac while it has no worktree and no git on its PATH: a note with no repair. */
    noWorktreeNote: { note: `The folder ${worktrees} holds 0 worktrees.`, check: `du -sh '${worktrees}'/*/*` },
    write,
    program,
    /**
     * Listens on the socket of telemetry, as `lander telemetry` does, until the fake Mac goes, and writes the lines on each connection: by
     * default the lines of telemetry of this build that found rex, has no read that keeps failing, and resumed no agent.
     */
    telemetry(lines: readonly object[] = [{ pid: process.pid, build }, { failing: [], rexFound: true, resumed: [], release: null }]) {
      const socket = join(dirname(database), "telemetry.sock");
      mkdirSync(dirname(socket), { recursive: true });
      const said = lines.map((line) => `${JSON.stringify(line)}\n`).join("");
      const listener = Bun.listen({ unix: socket, socket: { open: (client) => void client.write(said), data() {} } });
      listeners.push(listener);
      return listener;
    },
    [Symbol.dispose]() {
      for (const listener of listeners) listener.stop(true);
    },
  };
}

/**
 * Each file and folder under the folder with its size, its time of change, and a hash of its bytes, and each row of each table of the
 * database. Excludes SQLite's ephemeral `-shm` index file, because reading a WAL database updates `-shm` read-lock metadata without
 * changing `lander.db`, `lander.db-wal`, or any row.
 */
export function snapshot(root: string, database: string) {
  const shm = `${database}-shm`;
  const files = [...new Bun.Glob("**").scanSync({ cwd: root, dot: true, onlyFiles: false })]
    .filter((path) => join(root, path) !== shm)
    .sort()
    .map((path) => {
      const full = join(root, path);
      const stat = lstatSync(full);
      return { path, size: stat.size, changed: stat.mtimeMs, hash: stat.isFile() ? Bun.hash(readFileSync(full)) : undefined };
    });
  const db = connectDatabase(database, true);
  try {
    const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all();
    return { files, rows: tables.map(({ name }) => ({ name, rows: db.query(`SELECT * FROM "${name}"`).all() })) };
  } finally {
    db.close();
  }
}
