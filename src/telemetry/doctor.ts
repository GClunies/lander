import { homedir } from "node:os";
import { join } from "node:path";
import { ConfigError } from "../core/config/field.ts";
import { loadRepo, loadUserConfig, type UserConfig, userConfigFile } from "../core/config/load.ts";
import { folderName, type SharedSkill, sharedSkills } from "../core/config/skills.ts";
import type { Command, HarnessName, RepoEntry, SkillName, TrackerName } from "../core/config/user-file.ts";
import { userDatabaseFile } from "../core/database.ts";
import { setupFor } from "../harness/adapters.ts";
import { quote } from "../harness/command.ts";
import { reachOf } from "../harness/setup.ts";
import { connectGitHub, GitHubError, ghToken, RateLimited } from "./github.ts";
import { telemetryRuns } from "./process/socket.ts";
import { connectLinear, LinearRequestError, linearToken, linearTokenCommand } from "./tracker/linear.ts";
import { connectStatusReads, type StatusReads } from "./tracker/statuses.ts";

/** A fault that stops Lander, and the command that repairs it, for example `gh auth login`. */
export type Fault = { readonly fault: string; readonly repair: string };

/**
 * A note about what Lander cannot see, for example a folder of a harness: the note, the command that shows the user what Lander cannot
 * see, and the command that repairs it. A note is not a fault.
 */
type Note = { readonly note: string; readonly check: string; readonly repair: string };

/** The faults and the notes of the checks of `lander doctor`. */
export type Findings = { readonly faults: Fault[]; readonly notes: Note[] };

/** What the checks read from the Mac: the PATH that finds each program, and the home folder of `config.toml` and of the database. */
type Environment = { readonly PATH: string; readonly home: string };

/** The command of a harness that Lander runs, with its key in `config.toml`. */
type HarnessCommand = { readonly key: string; readonly command: Command };

/** A program that exits with 0 when Lander can use what the program checks. */
type ProgramCheck = { readonly run: readonly [program: string, ...args: string[]]; readonly fault: string; readonly repair: string };

/** The sign-in of a Tracker, and whether the Repos of a check use the Tracker. */
type SignIn = ProgramCheck & { readonly tracker: TrackerName; readonly usedBy: (repos: readonly RepoEntry[]) => boolean };

/**
 * The sign-in of each Tracker of the Repos. Telemetry reads GitHub with the sign-in of gh, and `--no-refresh` keeps gh
 * from writing a new token. Telemetry reads Linear with the API key that `linearTokenCommand` prints, so the check runs
 * the same command, and the key goes nowhere.
 */
const signIns: readonly SignIn[] = [
  {
    run: ["gh", "auth", "status", "--active", "--hostname", "github.com", "--no-refresh"],
    fault: "gh is not signed in to github.com.",
    repair: "gh auth login",
    tracker: "github",
    usedBy: () => true,
  },
  {
    run: linearTokenCommand,
    fault: "linear is not signed in to Linear.",
    repair: "linear auth login",
    tracker: "linear",
    usedBy: (repos) => repos.some(({ linear }) => linear.length > 0),
  },
];

/** `--autostart=false` keeps rex from starting a server, so the check changes nothing. */
const rexServer: ProgramCheck = { run: ["rex", "--autostart=false", "server", "status"], fault: "Rex does not run.", repair: "rex server start" };

function userEnvironment(): Environment {
  return { PATH: Bun.env.PATH ?? "", home: homedir() };
}

/** The command that opens a config file in the editor of the user. */
function editCommand(file: string): string {
  return `$EDITOR ${quote(file)}`;
}

/** The program that a command runs: its first word that is not a variable assignment, for example "claude" in "FOO=1 claude --model fable". */
function programOf(command: Command): string {
  return command.trim().split(/\s+/).find((word) => !/^\w+=/.test(word)) ?? "";
}

/** Lander checks only that the program of the command is on the PATH. It never runs the program, and it reads no configuration of the harness. */
function harnessFault({ key, command }: HarnessCommand, env: Environment): Fault | undefined {
  const program = programOf(command);
  if (Bun.which(program, { PATH: env.PATH }) !== null) return undefined;
  return { fault: `The program "${program}" of ${key} is not on the PATH.`, repair: editCommand(userConfigFile(env.home)) };
}

async function programFault({ run: [program, ...args], fault, repair }: ProgramCheck, env: Environment): Promise<Fault | undefined> {
  const path = Bun.which(program, { PATH: env.PATH });
  const passes = path !== null && (await Bun.spawn([path, ...args], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).exited) === 0;
  return passes ? undefined : { fault, repair };
}

async function telemetryFault(env: Environment): Promise<Fault | undefined> {
  if (await telemetryRuns(userDatabaseFile(env.home))) return undefined;
  return { fault: "Telemetry does not run.", repair: "lander" };
}

/** The fault of a config file that does not load. */
async function configFault(error: unknown): Promise<Fault> {
  if (!(error instanceof ConfigError)) throw error;
  const fault = (await Bun.file(error.file).exists()) ? error.message : `${error.file} does not exist.`;
  return { fault, repair: editCommand(error.file) };
}

/** The fault of the sign-in of each Tracker that the Repos use and that is not signed in. */
async function signInFaults(repos: readonly RepoEntry[], env: Environment): Promise<ReadonlyMap<TrackerName, Fault>> {
  const found = await Promise.all(signIns.filter(({ usedBy }) => usedBy(repos)).map(async (check) => ({ tracker: check.tracker, fault: await programFault(check, env) })));
  return new Map(found.flatMap(({ tracker, fault }) => (fault === undefined ? [] : [[tracker, fault] as const])));
}

/**
 * The faults of the harness commands and the Repos, and of what each of them needs: the sign-ins, Rex, and telemetry. A caller that also
 * reads the faults of the sign-ins gives them.
 */
async function faultsOf(commands: readonly HarnessCommand[], repos: readonly RepoEntry[], env: Environment, signedOut = signInFaults(repos, env)): Promise<Fault[]> {
  const found = await Promise.all([
    ...commands.map((command) => harnessFault(command, env)),
    signedOut.then((faults) => [...faults.values()]),
    programFault(rexServer, env),
    telemetryFault(env),
    ...repos.map((repo) => loadRepo(repo).then(() => undefined, configFault)),
  ]);
  return found.flat().filter((fault) => fault !== undefined);
}

/** The skill keys of the table of each harness. */
const skillKeys = ["plan_skill", "work_skill", "qa_skill", "review_skill", "writing_skill"] as const;

/**
 * The findings of a skill of the harness in the shared skill folders. A skill in no shared folder belongs to the harness, which Lander does
 * not see, and a folder that the harness reads gives it the skill, so neither has a finding. A folder that the harness reads only through a
 * folder of its own gives a note, because Lander does not read that folder. Else each folder of the skill gives a fault with its repair.
 */
export function skillFindings(harness: HarnessName, key: string, skill: SkillName | undefined, shared: readonly SharedSkill[]): Findings {
  const places = shared.filter(({ name }) => name === skill).map((place) => ({ place, reach: reachOf(setupFor(harness), place) }));
  if (places.some(({ reach }) => reach.kind === "reads")) return { faults: [], notes: [] };
  const notes = places.flatMap(({ place, reach }) =>
    reach.kind === "through" ? [{ note: `The harness ${harness} reads ${folderName(place)} only through a folder of its own, which Lander does not read.`, check: reach.check, repair: reach.repair }] : [],
  );
  if (notes.length > 0) return { faults: [], notes };
  const faults = places.flatMap(({ place, reach }) =>
    reach.kind === "missing" ? [{ fault: `The harness ${harness} does not read ${folderName(place)}, so it does not find the skill ${skill} of ${key}.`, repair: reach.repair }] : [],
  );
  return { faults, notes: [] };
}

/** The findings of the skills of the mission harness, with one note for each folder, also when the folder holds more than one of the skills. */
async function skillFindingsOf({ mission, harness, repos }: UserConfig, env: Environment): Promise<Findings> {
  const shared = await sharedSkills(env.home, repos);
  const found = skillKeys.map((key) => skillFindings(mission.harness, `harness.${mission.harness}.${key}`, harness[mission.harness][key], shared));
  const notes = new Map(found.flatMap(({ notes }) => notes).map((note) => [note.note, note]));
  return { faults: found.flatMap(({ faults }) => faults), notes: [...notes.values()] };
}

/**
 * The command that repairs a read of the statuses of each Tracker that fails: the sign-in, with the scope `project` of GitHub, which reads
 * and sets the Status field of a GitHub Project.
 */
const statusRepairs: Record<TrackerName, string> = { github: "gh auth refresh --hostname github.com --scopes project", linear: "linear auth login" };

/** The `status` of each rung of the Repo, with its key, or none when the `.lander.toml` does not load, which is a fault of its own. */
async function rungStatuses(entry: RepoEntry): Promise<{ status: string; key: string }[]> {
  try {
    const { rungs } = await loadRepo(entry);
    return rungs.flatMap(({ status }, index) => (status === undefined ? [] : [{ status, key: `rungs[${index}].status` }]));
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return [];
  }
}

/**
 * The faults of the `status` of each rung of the Repo: each status that no place of the statuses of a source of the Repo has, and each
 * place with a status of a rung that does not have the status that Lander sets there when a payload lands. A Tracker that is not signed
 * in has a fault of its own, so the check reads none of its sources.
 */
async function statusFaults(entry: RepoEntry, reads: StatusReads, signedOut: ReadonlyMap<TrackerName, Fault>): Promise<Fault[]> {
  const statuses = await rungStatuses(entry);
  if (statuses.length === 0) return [];
  const file = join(entry.path, ".lander.toml");
  const trackers = (["github", "linear"] as const).filter((tracker) => !signedOut.has(tracker));
  const sources = trackers.flatMap((tracker) => entry[tracker].map((source) => ({ tracker, source })));
  const found = await Promise.all(
    sources.map(async ({ tracker, source }): Promise<Fault[]> => {
      try {
        const { name, places } = await reads[tracker](source);
        const missing = statuses
          .filter(({ status }) => !places.some((place) => place.statuses.includes(status)))
          .map(({ status, key }) => ({ fault: `Lander finds no status "${status}" in ${name}, which ${key} of ${file} names.`, repair: editCommand(file) }));
        const noLanded = places.flatMap(({ place, statuses: names, landed }) =>
          landed === undefined || names.includes(landed.status) || !statuses.some(({ status }) => names.includes(status))
            ? []
            : [{ fault: `${place} has no status "${landed.status}", which Lander sets when a payload whose Issue got the status of a rung lands.`, repair: landed.repair }],
        );
        return [...missing, ...noLanded];
      } catch (error) {
        if (!(error instanceof GitHubError || error instanceof LinearRequestError || error instanceof RateLimited)) throw error;
        return [{ fault: `Lander could not read the statuses of ${source}. ${error.message}`, repair: statusRepairs[tracker] }];
      }
    }),
  );
  return found.flat();
}

/** The keys of the config that give the harness of a mission and its command. */
type MissionHarness = Pick<UserConfig, "mission" | "harness">;

function missionCommand({ mission, harness }: MissionHarness): HarnessCommand {
  return { key: `harness.${mission.harness}.command`, command: harness[mission.harness].command };
}

/** The faults that stop a mission in the Repo: the checks of `lander doctor` for the harness and the Repo of the mission. A mission starts only with no fault. */
export function missionFaults(config: MissionHarness, repo: RepoEntry, env = userEnvironment()): Promise<Fault[]> {
  return faultsOf([missionCommand(config)], [repo], env);
}

/**
 * The findings of each harness command, each Repo with the `status` of each of its rungs, and each skill of the mission harness of
 * `config.toml`. A bad `config.toml` is one fault, and the checks that need no config run too. `reads` reads the statuses of the Trackers.
 */
export async function doctorFindings(env = userEnvironment(), reads = connectStatusReads(connectGitHub(ghToken, fetch, Date.now), connectLinear(linearToken, Date.now))): Promise<Findings> {
  let config: UserConfig;
  try {
    config = await loadUserConfig(userConfigFile(env.home));
  } catch (error) {
    return { faults: [await configFault(error), ...(await faultsOf([], [], env))], notes: [] };
  }
  const commands = [missionCommand(config), { key: "chat.command", command: config.chat.command }];
  const signedOut = signInFaults(config.repos, env);
  const [faults, statuses, skills] = await Promise.all([
    faultsOf(commands, config.repos, env, signedOut),
    Promise.all(config.repos.map(async (repo) => statusFaults(repo, reads, await signedOut))),
    skillFindingsOf(config, env),
  ]);
  return { faults: [...faults, ...statuses.flat(), ...skills.faults], notes: skills.notes };
}

/**
 * `lander doctor`: prints one line for each fault, with the command that repairs it, then one line for each note, and gives the exit code,
 * 0 with no fault and 1 with one. A note does not change the exit code.
 */
export async function runDoctor(): Promise<number> {
  const { faults, notes } = await doctorFindings();
  const lines = [
    ...(faults.length === 0 ? ["Lander finds no fault."] : faults.map(({ fault, repair }) => `${fault} Repair: ${repair}`)),
    ...notes.map(({ note, check, repair }) => `Note: ${note} Check: ${check} Repair: ${repair}`),
  ];
  console.log(lines.join("\n"));
  return faults.length === 0 ? 0 : 1;
}
