import type { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { connectDatabase, openUserDatabase, userDatabaseFile } from "../../../src/core/database.ts";
import { landerTheme } from "../../../src/board/theme/theme.ts";
import { openScreen } from "../screen.ts";
import { scratchFolder } from "../../scratch.ts";

/** The version of the database, and the count of commits that the connection sees from other connections. */
const stateOf = (db: Database) => ({
  user_version: db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version,
  data_version: db.query<{ data_version: number }, []>("PRAGMA data_version").get()?.data_version,
});

test.each([
  ["q", "q"],
  ["ctrl+c", "\x03"],
])(
  "a board that is open when a newer build migrates the database says to run lander again, writes nothing, and quits on %s",
  async (_, quit) => {
    const home = scratchFolder("lander-home-");
    openUserDatabase(home).close();
    await using screen = await openScreen(home);
    await screen.waitFor((l) => l[3]?.includes("No Repos yet.") === true);

    // A newer build drops a table that this build reads, and raises the version past each migration that this build knows.
    const db = connectDatabase(userDatabaseFile(home));
    const { user_version: known = 0 } = stateOf(db);
    db.transaction(() => {
      db.exec("DROP TABLE blocked_by");
      db.exec(`PRAGMA user_version = ${known + 1}`);
    })();

    const frame = (await screen.waitFor((l) => l[1]?.includes("again.") === true)).map((line) => line.trimEnd());
    expect(frame).toEqual([" ◆ Lander", " A newer build changed the database. Quit with q, and run lander again.", ...Array.from({ length: 22 }, () => "")]);
    expect([screen.colorsAt(1, 0).fg, screen.colorsAt(1, 1).fg]).toEqual([landerTheme.accent, landerTheme.bad]);
    const after = stateOf(db);
    // More than the 250 ms of the watch of the database and the frames of the board, so a read or a write of the old board shows.
    await Bun.sleep(2_000);
    // An error of the board shows in the console of OpenTUI, with its stack.
    expect(screen.lines().join("\n")).not.toMatch(/Error|Console/);
    expect(stateOf(db)).toEqual({ ...after, user_version: known + 1 });
    db.close();

    screen.press(quit);
    expect(await screen.board.exited).toBe(0);
    await screen.waitFor(screen.left);
  },
  { timeout: 20_000 },
);
