import { homedir } from "node:os";
import { join } from "node:path";
import { ConfigError } from "../core/config/field.ts";
import { loadRepo, loadUserConfig, type UserConfig, userConfigFile } from "../core/config/load.ts";
import { folderName, installCommand, type SharedSkill, sharedSkills } from "../core/config/skills.ts";
import { type Command, type HarnessName, landerWriting, type RepoEntry, type SkillName, type TrackerName } from "../core/config/user-file.ts";
import { userDatabaseFile } from "../core/database.ts";
import { placeOf } from "../core/sync/write.ts";
import { setupFor } from "../harness/adapters.ts";
import { quote } from "../harness/command.ts";
import { rexServerRuns } from "../harness/rex.ts";
import { reachOf } from "../harness/setup.ts";
import type { FailureKind } from "./failure-kind.ts";
import { connectGitHub, GitHubError, ghSignedIn, ghToken, RateLimited } from "./github.ts";
import { connectTelemetry, type FailingRead, noRexNotice, telemetryRuns } from "./process/socket.ts";
import { connectLinear, LinearRequestError, linearSignedIn, linearToken } from "./tracker/linear.ts";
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

/**
 * What the checks read from the Mac: the PATH that finds each program, the REX_BIN_DIR that Rex sets in its own terminals, the home
 * folder of `config.toml`, of the database, and of the folder where the Rex app installs rex, and the folder of the Mac apps, which holds
 * `Rex.app`.
 */
type Environment = { readonly PATH: string; readonly REX_BIN_DIR: string | undefined; readonly home: string; readonly applications: string };

/** The command of a harness that Lander runs, with its key in `config.toml`. */
type HarnessCommand = { readonly key: string; readonly command: Command };

/** A check that the owning module of a program runs with the environment of Lander, and the fault when it does not pass. */
type ProgramCheck = { readonly passes: (env: Environment) => Promise<boolean>; readonly fault: string; readonly repair: string };

/** The sign-in of a Tracker, and whether the Repos of a check use the Tracker. */
type SignIn = ProgramCheck & { readonly tracker: TrackerName; readonly usedBy: (repos: readonly RepoEntry[]) => boolean };

/** The sign-in of each Tracker of the Repos, with the sign-in of gh and of linear that telemetry reads. */
const signIns: readonly SignIn[] = [
  {
    passes: ({ PATH }) => ghSignedIn(PATH),
    fault: "gh is not signed in to github.com.",
    repair: "gh auth login",
    tracker: "github",
    usedBy: () => true,
  },
  {
    passes: ({ PATH }) => linearSignedIn(PATH),
    fault: "linear is not signed in to Linear.",
    repair: "linear auth login",
    tracker: "linear",
    usedBy: (repos) => repos.some(({ linear }) => linear.length > 0),
  },
];

const rexServer: ProgramCheck = { passes: rexServerRuns, fault: "Rex does not run.", repair: "rex server start" };

function userEnvironment(): Environment {
  return { PATH: Bun.env.PATH ?? "", REX_BIN_DIR: Bun.env.REX_BIN_DIR, home: homedir(), applications: "/Applications" };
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

async function programFault({ passes, fault, repair }: ProgramCheck, env: Environment): Promise<Fault | undefined> {
  return (await passes(env)) ? undefined : { fault, repair };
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
const skillKeys = ["work_skill", "qa_skill", "review_skill", "writing_skill"] as const;

/**
 * The findings of a skill of the harness in the shared skill folders. A folder that the harness reads gives it the skill, so it has no
 * finding. A folder that the harness reads only through a folder of its own gives a note, because Lander does not read that folder. Else
 * the writing skill of Lander gives one fault with the command that installs it, because Lander knows that command, and the install
 * reaches each Repo. Any other skill in no shared folder belongs to the harness, which Lander does not see, so it has no finding, and each
 * folder of the skill gives a fault with its repair.
 */
function skillFindings(harness: HarnessName, key: string, skill: SkillName | undefined, shared: readonly SharedSkill[]): Findings {
  const places = shared.filter(({ name }) => name === skill).map((place) => ({ place, reach: reachOf(setupFor(harness), place) }));
  if (places.some(({ reach }) => reach.kind === "reads")) return { faults: [], notes: [] };
  const notes = places.flatMap(({ place, reach }) =>
    reach.kind === "through" ? [{ note: `The harness ${harness} reads ${folderName(place)} only through a folder of its own, which Lander does not read.`, check: reach.check, repair: reach.repair }] : [],
  );
  if (notes.length > 0) return { faults: [], notes };
  if (skill === landerWriting) {
    return { faults: [{ fault: `No shared skill folder that the harness ${harness} reads has the skill ${skill} of ${key}.`, repair: installCommand(skill) }], notes: [] };
  }
  const faults = places.flatMap(({ place, reach }) =>
    reach.kind === "missing" ? [{ fault: `The harness ${harness} does not read ${folderName(place)}, so it does not find the skill ${skill} of ${key}.`, repair: reach.repair }] : [],
  );
  return { faults, notes: [] };
}

/** The findings of the skills of the agent harness, with one note for each folder, also when the folder holds more than one of the skills. */
async function skillFindingsOf({ agent, harness, repos }: UserConfig, env: Environment): Promise<Findings> {
  const shared = await sharedSkills(env.home, repos);
  const found = skillKeys.map((key) => skillFindings(agent.harness, `harness.${agent.harness}.${key}`, harness[agent.harness][key], shared));
  const notes = new Map(found.flatMap(({ notes }) => notes).map((note) => [note.note, note]));
  return { faults: found.flatMap(({ faults }) => faults), notes: [...notes.values()] };
}

/** The sign-in of each Tracker, with the scope `project` of GitHub, which reads and sets the Status field of a GitHub Project. */
const signInRepairs: Record<TrackerName, string> = { github: "gh auth refresh --hostname github.com --scopes project", linear: "linear auth login" };

const statusPages: Record<TrackerName, string> = { github: "https://www.githubstatus.com", linear: "https://linearstatus.com" };

/**
 * The command that repairs a read of a Tracker that fails, of the statuses or of telemetry, by the kind of its failure: the sign-in of the
 * Tracker, the edit of `file`, the file that names what the Tracker does not find, the status page of the Tracker, or a new Issue on Lander
 * for a query of Lander that the Tracker refuses. The switch has no default, so tsc fails on a kind with no repair.
 */
function readRepair(tracker: TrackerName, kind: FailureKind, file: string): string {
  switch (kind) {
    case "signIn":
      return signInRepairs[tracker];
    case "notFound":
      return editCommand(file);
    case "unavailable":
      return `open ${statusPages[tracker]}`;
    case "refused":
      return "gh issue create --repo GClunies/lander";
  }
}

/**
 * The file that names the source of a read that keeps failing: for the rungs, the `.lander.toml` of the Repo of the GitHub repository,
 * whose `live` strategies name its workflows, branches, and environments, and else, or with no such Repo, `config.toml`.
 */
function fileOf({ source, read }: FailingRead, repos: readonly RepoEntry[], env: Environment): string {
  const repo = read === "rungs" ? repos.find(({ github }) => github.some((name) => name.toLowerCase() === source.toLowerCase())) : undefined;
  return repo === undefined ? userConfigFile(env.home) : join(repo.path, ".lander.toml");
}

/**
 * How long the check waits for the reads that keep failing and whether telemetry found rex. Telemetry of this build writes them with its
 * identity line, and telemetry of an older build writes only the reads, or neither.
 */
const failingWait = 1000;

/** The fault of telemetry that did not find rex. A telemetry that starts again looks for rex again. */
const noRex: Fault = { fault: noRexNotice, repair: "lander telemetry stop && lander" };

/**
 * The faults that the telemetry that runs tells on its socket: rex that it did not find, and each read that keeps failing, with the repair
 * of the kind of its failure. `repos` are the Repos of `config.toml`, or none when it does not load. Telemetry that does not run has a
 * fault of its own, and telemetry that tells neither in time gives no fault.
 */
async function toldFaults(env: Environment, repos: readonly RepoEntry[]): Promise<Fault[]> {
  const connection = await connectTelemetry(userDatabaseFile(env.home));
  if (connection === undefined) return [];
  const told = await new Promise<{ failing: readonly FailingRead[]; rexFound: boolean }>((resolve) => {
    const silent = setTimeout(() => resolve({ failing: [], rexFound: true }), failingWait);
    connection.watchFailing((failing, rexFound) => {
      clearTimeout(silent);
      resolve({ failing, rexFound });
    });
  });
  connection.end();
  const reads = told.failing.map((failure) => ({
    fault: `Telemetry cannot read the ${failure.read} of ${placeOf(failure.tracker, failure.source)}: ${failure.problem}`,
    repair: readRepair(failure.tracker, failure.kind, fileOf(failure, repos, env)),
  }));
  return told.rexFound ? reads : [noRex, ...reads];
}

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
 * place with a status of a rung that does not have the status that Lander sets there when an Issue lands. A Tracker that is not signed
 * in has a fault of its own, so the check reads none of its sources. A read that fails gives the repair of the kind of its failure, and a
 * GitHub rate limit the repair of a Tracker that does not answer. `config.toml` names each source.
 */
async function statusFaults(entry: RepoEntry, reads: StatusReads, signedOut: ReadonlyMap<TrackerName, Fault>, env: Environment): Promise<Fault[]> {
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
            : [{ fault: `${place} has no status "${landed.status}", which Lander sets when an Issue that got the status of a rung lands.`, repair: landed.repair }],
        );
        return [...missing, ...noLanded];
      } catch (error) {
        if (!(error instanceof GitHubError || error instanceof LinearRequestError || error instanceof RateLimited)) throw error;
        const kind = error instanceof RateLimited ? "unavailable" : error.kind;
        return [{ fault: `Lander could not read the statuses of ${source}. ${error.message}`, repair: readRepair(tracker, kind, userConfigFile(env.home)) }];
      }
    }),
  );
  return found.flat();
}

/** The keys of the config that give the harness of an agent and its command. */
type AgentHarness = Pick<UserConfig, "agent" | "harness">;

function agentCommand({ agent, harness }: AgentHarness): HarnessCommand {
  return { key: `harness.${agent.harness}.command`, command: harness[agent.harness].command };
}

/** The faults that stop an agent in the Repo: the checks of `lander doctor` for the harness and the Repo of the agent. An agent starts only with no fault. */
export function agentFaults(config: AgentHarness, repo: RepoEntry, env = userEnvironment()): Promise<Fault[]> {
  return faultsOf([agentCommand(config)], [repo], env);
}

/**
 * The findings of each harness command, each Repo with the `status` of each of its rungs, each skill of the agent harness of `config.toml`,
 * whether telemetry found rex, and each read that keeps failing in telemetry. A bad `config.toml` is one fault, and the checks that need no config run too. `reads`
 * reads the statuses of the Trackers.
 */
export async function doctorFindings(env = userEnvironment(), reads = connectStatusReads(connectGitHub(ghToken, fetch, Date.now), connectLinear(linearToken, Date.now))): Promise<Findings> {
  let config: UserConfig;
  try {
    config = await loadUserConfig(userConfigFile(env.home));
  } catch (error) {
    const [faults, failing] = await Promise.all([faultsOf([], [], env), toldFaults(env, [])]);
    return { faults: [await configFault(error), ...faults, ...failing], notes: [] };
  }
  const signedOut = signInFaults(config.repos, env);
  const [faults, failing, statuses, skills] = await Promise.all([
    faultsOf([agentCommand(config)], config.repos, env, signedOut),
    toldFaults(env, config.repos),
    Promise.all(config.repos.map(async (repo) => statusFaults(repo, reads, await signedOut, env))),
    skillFindingsOf(config, env),
  ]);
  return { faults: [...faults, ...failing, ...statuses.flat(), ...skills.faults], notes: skills.notes };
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
