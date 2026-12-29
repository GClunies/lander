import { existsSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { type BranchPrefix, branchPrefixOf } from "../../core/config/branch-prefix.ts";
import { ConfigError } from "../../core/config/field.ts";
import { type Config, loadRepo, loadUserConfig, type UserConfig, userConfigFile } from "../../core/config/load.ts";
import { folderName, installCommand, type SharedSkill, sharedSkills } from "../../core/config/skills.ts";
import { type Command, type HarnessName, landerWriting, type RepoEntry, type SkillName, type TrackerName } from "../../core/config/user-file.ts";
import { dataFolder, userDatabaseFile } from "../../core/database.ts";
import { placeOf } from "../../core/sync/change.ts";
import { setupFor } from "../../harness/adapters.ts";
import { quote } from "../../harness/command.ts";
import { rexServerRuns } from "../../harness/rex.ts";
import { reachOf } from "../../harness/setup.ts";
import type { FailureKind } from "../failure-kind.ts";
import { connectGitHub, type GitHub, GitHubError, ghSignedIn, ghToken, RateLimited } from "../github.ts";
import { version } from "../process/build.ts";
import { isNewer, latestReleasePage, releaseText } from "../process/release.ts";
import { type FailingRead, noRexNotice, telemetryLine, telemetryRuns } from "../process/socket.ts";
import { connectLinear, LinearRequestError, linearSignedIn, linearToken } from "../tracker/linear.ts";
import { connectStatusReads, type StatusReads } from "../tracker/statuses.ts";
import { branchCount, takesBranchPrefix, worktreeCount, worktreesFolder } from "../launch/worktree.ts";
import { behindNotes, originHeadFaults } from "./default-branch.ts";
import { repoYesNotes } from "./merge-answers.ts";

/** A fault that stops Lander, and the command that repairs it, for example `gh auth login`. */
export type Fault = { readonly fault: string; readonly repair: string };

/**
 * A note about what Lander cannot see, for example a folder of a harness, about a gap of a policy that stops no work, for example a
 * default branch that requires no pull request, or about what the agents left, for example their worktrees: the note, the command that
 * shows the user what the note names, and the command that repairs it, if the note has one. A note is not a fault.
 */
export type Note = { readonly note: string; readonly check: string; readonly repair?: string };

/** The faults and the notes of the checks of `lander doctor`. */
export type Findings = { readonly faults: Fault[]; readonly notes: Note[] };

/**
 * What the checks read from the Mac: the PATH that finds each program, the REX_BIN_DIR that Rex sets in its own terminals, the home
 * folder of `config.toml`, of the data folder, and of the folder where the Rex app installs rex, the folder of the Mac apps, which holds
 * `Rex.app`, and the free bytes of the disk of a folder that exists.
 */
type Environment = {
  readonly PATH: string;
  readonly REX_BIN_DIR: string | undefined;
  readonly home: string;
  readonly applications: string;
  readonly freeBytes: (folder: string) => Promise<number>;
};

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
  return {
    PATH: Bun.env.PATH ?? "",
    REX_BIN_DIR: Bun.env.REX_BIN_DIR,
    home: homedir(),
    applications: "/Applications",
    freeBytes: async (folder) => {
      const { bavail, bsize } = await statfs(folder);
      return bavail * bsize;
    },
  };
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

const gibibyte = 1024 ** 3;

/** The free space that the disk of the data folder needs, because each worktree of an agent and its builds go there. */
const leastFreeBytes = 5 * gibibyte;

/** The GiB of a count of bytes, rounded down to one decimal, so a disk just below the least free space never shows it. */
function gibibytes(bytes: number): number {
  return Math.floor((bytes / gibibyte) * 10) / 10;
}

/** The folder, or its nearest parent folder that exists: the data folder does not exist before the first run of Lander. */
function nearestFolder(folder: string): string {
  return existsSync(folder) ? folder : nearestFolder(dirname(folder));
}

/** The command that shows the size of each worktree of the agents. */
function worktreeSizes(home: string): string {
  return `du -sh ${quote(worktreesFolder(home))}/*/*`;
}

async function diskFault(env: Environment): Promise<Fault | undefined> {
  const folder = dataFolder(env.home);
  const free = await env.freeBytes(nearestFolder(folder));
  if (free >= leastFreeBytes) return undefined;
  return { fault: `The disk of ${folder} has ${gibibytes(free)} GiB free, less than ${gibibytes(leastFreeBytes)} GiB.`, repair: worktreeSizes(env.home) };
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

/** The fault of a branch prefix that git refuses as the start of a branch name. With no git on the PATH, the check has no fault. */
async function prefixFault({ prefix, source }: BranchPrefix, repo: RepoEntry, env: Environment): Promise<Fault | undefined> {
  if ((await takesBranchPrefix(prefix, env.PATH)) !== false) return undefined;
  const [file, key] = source === "config.toml" ? [userConfigFile(env.home), "agent.branch_prefix"] : [join(repo.path, ".lander.toml"), "branch_prefix"];
  return { fault: `${file}: ${key} must be a branch prefix that git accepts, and git refuses the branch "${prefix}x".`, repair: editCommand(file) };
}

/** The settings of a Repo whose `.lander.toml` loads: the file as it is now for `lander doctor`, and the Repo of the start for `agentFaults`. */
type SettingsOf = (repo: RepoEntry) => Promise<Pick<Config["repos"][number], "branch_prefix">>;

/** The fault of each `.lander.toml` that does not load, and of each branch prefix that git refuses. The Repos that take the prefix of `config.toml` share its fault. */
async function repoFaults(agent: AgentHarness["agent"], repos: readonly RepoEntry[], env: Environment, settingsOf: SettingsOf): Promise<Fault[]> {
  const found = await Promise.all(repos.map((repo) => settingsOf(repo).then((settings) => prefixFault(branchPrefixOf(agent, settings), repo, env), configFault)));
  return [...new Map(found.filter((fault) => fault !== undefined).map((fault) => [fault.fault, fault])).values()];
}

/**
 * The faults of the harness command of the config and of its Repos, and of what each of them needs: the sign-ins, Rex, telemetry, the free
 * space of the disk, the `.lander.toml` and the branch prefix of each Repo from `settingsOf`, and the `origin/HEAD` of each Repo that git reads.
 * With no config, because `config.toml` does not load, the checks that need no config run. A caller that also reads the faults of the sign-ins gives them.
 */
async function faultsOf(
  config: (AgentHarness & { readonly repos: readonly RepoEntry[] }) | undefined,
  env: Environment,
  settingsOf: SettingsOf = loadRepo,
  signedOut = signInFaults(config?.repos ?? [], env),
): Promise<Fault[]> {
  const found = await Promise.all([
    config === undefined ? undefined : harnessFault(agentCommand(config), env),
    signedOut.then((faults) => [...faults.values()]),
    programFault(rexServer, env),
    telemetryFault(env),
    diskFault(env),
    config === undefined ? [] : repoFaults(config.agent, config.repos, env, settingsOf),
    originHeadFaults(config?.repos ?? [], env.PATH),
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
 * How long the check waits for what telemetry tells: the reads that keep failing, whether telemetry found rex, and the newer release.
 * Telemetry of this build writes them with its identity line.
 */
const toldWait = 1000;

/** The fault of telemetry that did not find rex. A telemetry that starts again looks for rex again. */
const noRex: Fault = { fault: noRexNotice, repair: "lander telemetry stop && lander" };

/**
 * The findings that the telemetry that runs tells on its socket: a fault for rex that it did not find, a fault for each read that keeps
 * failing, with the repair of the kind of its failure, and a note for the release of Lander that telemetry tells when it is newer than
 * `current`, the version of this binary. `repos` are the Repos of `config.toml`, or none when it does not load. Telemetry that does not
 * run has a fault of its own, and telemetry of another build, which runs other code, or that tells nothing in time gives no finding.
 */
async function toldFindings(env: Environment, repos: readonly RepoEntry[], current: string): Promise<Findings> {
  const told = await telemetryLine(userDatabaseFile(env.home), toldWait);
  if (told === undefined) return { faults: [], notes: [] };
  const reads = told.failing.map((failure) => ({
    fault: `Telemetry cannot read the ${failure.read} of ${placeOf(failure.tracker, failure.source)}: ${failure.problem}`,
    repair: readRepair(failure.tracker, failure.kind, fileOf(failure, repos, env)),
  }));
  const notes = told.release === null || !isNewer(told.release.version, current) ? [] : [{ note: releaseText(told.release), check: `open ${latestReleasePage}`, repair: "lander upgrade" }];
  return { faults: told.rexFound ? reads : [noRex, ...reads], notes };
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

// The fields come from https://docs.github.com/en/rest/repos/repos#get-a-repository, https://docs.github.com/en/rest/repos/rules#get-rules-for-a-branch,
// and https://docs.github.com/en/rest/branches/branch-protection#get-branch-protection.
const repository = z.object({ default_branch: z.string(), permissions: z.object({ admin: z.boolean() }) });
const branchRules = z.array(z.object({ type: z.string() }));
const classicProtection = z.object({ required_pull_request_reviews: z.object({}).optional() });

/** Whether a branch requires a pull request, or GitHub hides its classic protection from a login that is not an admin of the repository. */
type Requirement = "required" | "missing" | "hidden";

/** The path of the active rules of the branch, which the check reads and the note shows with `gh api`. */
function rulesPath(source: string, branch: string): string {
  return `repos/${source}/rules/branches/${encodeURIComponent(branch)}`;
}

/**
 * Whether the branch requires a pull request: through an active rule of the type `pull_request`, or else through a classic branch
 * protection with `required_pull_request_reviews`. GitHub answers 404 for the classic protection of a branch that has none, and also of a
 * protected branch to a login that is not an admin of the repository, so a 404 to such a login is `hidden`.
 */
async function requiresPullRequest(github: GitHub, source: string, branch: string, admin: boolean): Promise<Requirement> {
  const rules = await github.get(`/${rulesPath(source, branch)}`, branchRules);
  if (rules.some(({ type }) => type === "pull_request")) return "required";
  try {
    const { required_pull_request_reviews } = await github.get(`/repos/${source}/branches/${encodeURIComponent(branch)}/protection`, classicProtection);
    return required_pull_request_reviews === undefined ? "missing" : "required";
  } catch (error) {
    if (!(error instanceof GitHubError && error.kind === "notFound")) throw error;
    return admin ? "missing" : "hidden";
  }
}

/**
 * A note of the default branch of the GitHub repository, with the command that shows the rules of the branch, or the repository when
 * Lander could not read the branch, and the command that opens the settings of its branches.
 */
function branchNote(source: string, branch: string | undefined, note: string): Note {
  const shown = branch === undefined ? `repos/${source}` : rulesPath(source, branch);
  return { note, check: `gh api ${quote(shown)}`, repair: `open ${quote(`https://github.com/${source}/settings/branches`)}` };
}

/**
 * The note of a GitHub repository whose default branch requires no pull request, or whose requirement Lander could not check. GitHub
 * enforces the requirement, so the check only reads, and it does not check who can bypass it.
 */
async function pullRequestNote(github: GitHub, source: string): Promise<Note | undefined> {
  let branch: string | undefined;
  let problem: string;
  try {
    const { default_branch, permissions } = await github.get(`/repos/${source}`, repository);
    branch = default_branch;
    switch (await requiresPullRequest(github, source, branch, permissions.admin)) {
      case "required":
        return undefined;
      case "missing":
        return branchNote(source, branch, `The default branch ${branch} of ${source} requires no pull request.`);
      case "hidden":
        problem = "GitHub shows the classic branch protection only to an admin of the repository.";
    }
  } catch (error) {
    if (error instanceof RateLimited) problem = `GitHub accepts no request before ${new Date(error.until).toISOString()}.`;
    else if (error instanceof GitHubError) problem = error.message;
    else throw error;
  }
  const named = branch === undefined ? "the default branch" : `the default branch ${branch}`;
  return branchNote(source, branch, `Lander could not check whether ${named} of ${source} requires a pull request. ${problem}`);
}

/** The note of each GitHub repository of the Repos whose default branch requires no pull request. With gh not signed in, its sign-in is the one finding of GitHub, so the check reads nothing. */
async function pullRequestNotes(repos: readonly RepoEntry[], github: GitHub, signedOut: ReadonlyMap<TrackerName, Fault>): Promise<Note[]> {
  if (signedOut.has("github")) return [];
  const notes = await Promise.all(repos.flatMap((repo) => repo.github).map((source) => pullRequestNote(github, source)));
  return notes.filter((note) => note !== undefined);
}

function counted(count: number, one: string, more: string): string {
  return `${count} ${count === 1 ? one : more}`;
}

/** The part of the worktree note of the branches under the branch prefix of the Repo, or none when git cannot read the Repo or its `.lander.toml`, which has a fault of its own, does not load. */
async function branchPart(agent: AgentHarness["agent"], repo: RepoEntry, PATH: string): Promise<string[]> {
  const loaded = await loadRepo(repo).catch((error: unknown) => {
    if (!(error instanceof ConfigError)) throw error;
  });
  if (loaded === undefined) return [];
  const { prefix } = branchPrefixOf(agent, loaded);
  const count = await branchCount(repo.path, prefix, PATH);
  return count === undefined ? [] : [`the Repo ${repo.name} has ${counted(count, `${prefix}* branch`, `${prefix}* branches`)}`];
}

/** The note of the count of the worktrees of the agents, and of the branches under the branch prefix of each Repo of the config. */
async function worktreeNote(config: Pick<UserConfig, "agent" | "repos"> | undefined, env: Environment): Promise<Note> {
  const [worktrees, branches] = await Promise.all([
    worktreeCount(env.home),
    Promise.all(config === undefined ? [] : config.repos.map((repo) => branchPart(config.agent, repo, env.PATH))),
  ]);
  const parts = [`The folder ${worktreesFolder(env.home)} holds ${counted(worktrees, "worktree", "worktrees")}`, ...branches.flat()];
  return { note: `${new Intl.ListFormat("en").format(parts)}.`, check: worktreeSizes(env.home) };
}

/** The keys of the config that give the harness of an agent, its command, and the branch prefix of its worktree. */
type AgentHarness = Pick<UserConfig, "agent" | "harness">;

function agentCommand({ agent, harness }: AgentHarness): HarnessCommand {
  return { key: `harness.${agent.harness}.command`, command: harness[agent.harness].command };
}

/** The faults that stop an agent in the Repo: the checks of `lander doctor` for the harness and the Repo of the agent, with the branch prefix that the Repo gives the branch of the start. An agent starts only with no fault. */
export function agentFaults(config: AgentHarness, repo: RepoEntry & Pick<Config["repos"][number], "branch_prefix">, env = userEnvironment()): Promise<Fault[]> {
  return faultsOf({ ...config, repos: [repo] }, env, (entry) => loadRepo(entry).then(() => repo));
}

/**
 * The findings of each harness command, each Repo with the `status` of each of its rungs and the pull request requirement of each of its
 * GitHub repositories, each skill of the agent harness of `config.toml`, whether telemetry found rex, each read that keeps failing in
 * telemetry, the release of Lander that telemetry found when it is newer than `current`, the version of this binary, the free space
 * of the disk, with the note of the worktrees and the branches under the branch prefix of each Repo, the `origin/HEAD` of each Repo that git reads, with a note for
 * a local default branch that is behind `origin/<branch>` as the last fetch left it, and each yes for every PR of a Repo that the database keeps.
 * A bad `config.toml` is one fault, and the checks that need no config run too. `reads` reads the statuses of the Trackers, and
 * `github` reads the pull request requirement. GitHub limits REST requests and GraphQL requests apart, so the check of the requirement has
 * a client of its own, and its rate limit gives a note and stops no read of the statuses. The checks only read.
 */
export async function doctorFindings(
  env = userEnvironment(),
  reads = connectStatusReads(connectGitHub(ghToken, fetch, Date.now), connectLinear(linearToken, Date.now)),
  github = connectGitHub(ghToken, fetch, Date.now),
  current = version,
): Promise<Findings> {
  let config: UserConfig;
  try {
    config = await loadUserConfig(userConfigFile(env.home));
  } catch (error) {
    const [faults, told, worktrees, repoYeses] = await Promise.all([faultsOf(undefined, env), toldFindings(env, [], current), worktreeNote(undefined, env), repoYesNotes(undefined, env.home)]);
    return { faults: [await configFault(error), ...faults, ...told.faults], notes: [...told.notes, worktrees, ...repoYeses] };
  }
  const signedOut = signInFaults(config.repos, env);
  const [faults, told, statuses, skills, pullRequests, behind, worktrees, repoYeses] = await Promise.all([
    faultsOf(config, env, loadRepo, signedOut),
    toldFindings(env, config.repos, current),
    Promise.all(config.repos.map(async (repo) => statusFaults(repo, reads, await signedOut, env))),
    skillFindingsOf(config, env),
    signedOut.then((out) => pullRequestNotes(config.repos, github, out)),
    behindNotes(config.repos, env.PATH),
    worktreeNote(config, env),
    repoYesNotes(config, env.home),
  ]);
  return { faults: [...faults, ...told.faults, ...statuses.flat(), ...skills.faults], notes: [...told.notes, ...skills.notes, ...pullRequests, ...behind, worktrees, ...repoYeses] };
}

/**
 * `lander doctor`: prints one line for each fault, with the command that repairs it, then one line for each note, and gives the exit code,
 * 0 with no fault and 1 with one. A note does not change the exit code.
 */
export async function runDoctor(): Promise<number> {
  const { faults, notes } = await doctorFindings();
  const lines = [
    ...(faults.length === 0 ? ["Lander finds no fault."] : faults.map(({ fault, repair }) => `${fault} Repair: ${repair}`)),
    ...notes.map(({ note, check, repair }) => `Note: ${note} Check: ${check}${repair === undefined ? "" : ` Repair: ${repair}`}`),
  ];
  console.log(lines.join("\n"));
  return faults.length === 0 ? 0 : 1;
}
