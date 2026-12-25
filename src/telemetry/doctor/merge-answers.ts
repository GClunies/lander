import { type Database, SQLiteError } from "bun:sqlite";
import { ConfigError } from "../../core/config/field.ts";
import { loadRepo, type UserConfig } from "../../core/config/load.ts";
import { openReadOnlyDatabase, userDatabaseFile } from "../../core/database.ts";
import { readKeptRepoYeses, readRepoYeses, type RepoYes } from "../../core/merge.ts";
import { quote } from "../../harness/command.ts";

/** A note of `lander doctor` about a merge answer: what Lander keeps, the command that checks it, and the repair. */
type YesNote = { readonly note: string; readonly check: string; readonly repair: string };

/**
 * A stored yes for every PR of a Repo, as the doctor knows it: with the merge gate that a file sets in place of it, or with the file that
 * does not load, so the doctor cannot tell whether a file sets the gate.
 */
type DoctorYes = Omit<RepoYes, "ignoredBy"> & ({ known: true; ignoredBy: RepoYes["ignoredBy"] } | { known: false; unread: string });

/** The note of a stored yes for every PR of a Repo, with the guide of the merge answers and the clear in the config menu. */
function repoYesNote(yes: DoctorYes): YesNote {
  const said = `Lander keeps a yes for every PR of the Repo ${yes.repo}, said in an agent tab at ${new Date(yes.said_at).toISOString()}`;
  const effect = !yes.known
    ? `and cannot tell whether a file sets the merge gate of the Repo in place of it, because ${yes.unread} does not load`
    : yes.ignoredBy === undefined
      ? "so its agents turn on auto-merge and ask nothing"
      : `and ignores it, because ${yes.ignoredBy.source} sets the merge gate of the Repo to ${yes.ignoredBy.mode}`;
  return { note: `${said}, ${effect}.`, check: "lander guide config", repair: `press , on the board, then choose clear on the row merge answer of ${yes.repo}` };
}

/** The stored yeses of the database for the config, or for no config when `config.toml` does not load. */
async function doctorYeses(db: Database, config: UserConfig | undefined): Promise<DoctorYes[]> {
  if (config === undefined) return readKeptRepoYeses(db).map((yes) => ({ ...yes, known: false, unread: "config.toml" }));
  const loaded = await Promise.all(
    config.repos.map(async (entry) => {
      try {
        return await loadRepo(entry);
      } catch (error) {
        if (!(error instanceof ConfigError)) throw error;
        return entry.name;
      }
    }),
  );
  const repos = loaded.filter((repo) => typeof repo !== "string");
  const unread = new Set(loaded.filter((repo) => typeof repo === "string"));
  return readRepoYeses(db, { gates: config.gates, repos }).map(({ ignoredBy, ...yes }) =>
    unread.has(yes.repo) ? { ...yes, known: false, unread: `the .lander.toml of ${yes.repo}` } : { ...yes, known: true, ignoredBy },
  );
}

/**
 * The note of each yes for every PR of a Repo that the database keeps, which exists also when telemetry does not run, or `config` is
 * undefined because `config.toml` does not load. The check opens the database read-only with no migration, so a missing database, one of
 * an older schema, and one of a newer build give no note. A database that SQLite cannot read gives one note with the error of SQLite.
 */
export async function repoYesNotes(config: UserConfig | undefined, home: string): Promise<YesNote[]> {
  const file = userDatabaseFile(home);
  let db: Database | undefined;
  try {
    db = openReadOnlyDatabase(file);
    return db === undefined ? [] : (await doctorYeses(db, config)).map(repoYesNote);
  } catch (error) {
    if (!(error instanceof SQLiteError)) throw error;
    return [{ note: `Lander could not read the merge answers in the database ${file}. ${error.message}`, check: `sqlite3 ${quote(file)} 'PRAGMA quick_check'`, repair: "gh issue create --repo GClunies/lander" }];
  } finally {
    db?.close();
  }
}
