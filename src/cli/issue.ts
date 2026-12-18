import type { Database } from "bun:sqlite";
import { type ConfigRepos, findIssue, findIssues } from "../core/agent.ts";
import type { Config } from "../core/config/load.ts";
import type { TrackerName } from "../core/config/user-file.ts";
import { type Blocker, type Named, type OptionKind, readIssueValues, readOptions, type StoredIssue, type TrackerOption } from "../core/sync/values.ts";
import { addCreate, addEdit, repoIdOf, type Change, type CreateTarget, kindWords, type NewIssue, placeOf, priorities, readWrites, trackerWords, type Write, writeText } from "../core/sync/write.ts";
import type { Control } from "../telemetry/agent.ts";
import type { TelemetryState, TelemetryWatch } from "../telemetry/process/background.ts";
import { changeFlags, type ChangeFlagName, trackersOf, usageOf } from "./usage.ts";

/** A change flag of the command line with its value. */
type Given = { flag: ChangeFlagName; value: string };

/** The flags of the command line: the change flags in their order, and each other flag that the command takes, by name. */
type Flags = { changes: Given[]; others: Map<string, string> };

/**
 * The flags of the arguments: each one is a flag and its value. Gives undefined for a flag that is not a change flag or one of `others`,
 * for a flag with no value, and for a flag given twice, except a flag that adds or removes, which can repeat.
 */
function parseFlags(args: readonly string[], others: readonly string[]): Flags | undefined {
  const flags: Flags = { changes: [], others: new Map() };
  for (let at = 0; at < args.length; at += 2) {
    const flag = args[at] ?? "";
    const value = args[at + 1];
    if (value === undefined) return undefined;
    if (others.includes(flag)) {
      if (flags.others.has(flag)) return undefined;
      flags.others.set(flag, value);
    } else if (Object.hasOwn(changeFlags, flag)) {
      const name = flag as ChangeFlagName;
      if (changeFlags[name].kind === "set" && flags.changes.some((given) => given.flag === name)) return undefined;
      flags.changes.push({ flag: name, value });
    } else return undefined;
  }
  return flags;
}

/** The refusal of a flag that the Tracker does not take, with the flags of the same field that it takes. */
function unfit(flag: ChangeFlagName, tracker: TrackerName): Error {
  const others = (Object.keys(changeFlags) as ChangeFlagName[]).filter((other) => changeFlags[other].field === changeFlags[flag].field && trackersOf(other).includes(tracker));
  return new Error(`${flag} is not for a ${trackerWords[tracker]} Issue.${others.length === 0 ? "" : ` Use ${others.join(" or ")}.`}`);
}

/**
 * Where the values of the changes resolve: the source of the Issue and its options, the words for the Issue in a reason, the values that
 * the Issue has now, the Project of its status, and the parent of its milestone, the Project of a Linear Issue.
 */
type Context = {
  db: Database;
  repos: ConfigRepos;
  tracker: TrackerName;
  source: string;
  who: string;
  options: TrackerOption[];
  current: { projects: Named[]; assignees: Named[]; milestone: Named | null };
  statusProject: () => Named | null;
  milestoneParent: string | null;
};

/** The value of the kind with the name: a value that the Issue has now, or an option of the source. A name that neither has throws. */
function named(context: Context, kind: OptionKind, parent: string | null, name: string, current: readonly Named[]): Named {
  const found = current.find((value) => value.name === name) ?? context.options.find((option) => option.kind === kind && option.parent === parent && option.name === name);
  if (found === undefined) throw new Error(`There is no ${kindWords[kind]} "${name}" in ${placeOf(context.tracker, context.source)}. Telemetry reads the values to pick on each poll.`);
  return { id: found.id, name: found.name };
}

/** The Issue of the source of the context whose key or URL is the reference. */
function blockerOf({ db, repos, tracker, source }: Context, reference: string): Blocker {
  const found = findIssues(db, reference, repos)
    .map(({ id }) => readIssueValues(db, id))
    .find((issue) => issue.tracker === tracker && issue.source.toLowerCase() === source.toLowerCase());
  if (found === undefined) throw new Error(`No Issue of ${placeOf(tracker, source)} has the key or the URL ${reference}.`);
  return { id: found.source_id, key: found.key };
}

/** The text of the file, or of stdin for `-`. */
async function bodyOf(path: string): Promise<string> {
  if (path === "-") return Bun.stdin.text();
  const file = Bun.file(path);
  if (!(await file.exists())) throw new Error(`There is no file ${path} for --body-file.`);
  return file.text();
}

/** The change that the flag makes. A flag that the Tracker does not take, and a value that does not resolve, throw the reason. */
async function changeOf(context: Context, { flag, value }: Given): Promise<Change> {
  if (!trackersOf(flag).includes(context.tracker)) throw unfit(flag, context.tracker);
  const spec = changeFlags[flag];
  switch (spec.field) {
    case "title":
      return { field: "title", kind: "set", value };
    case "body":
      return { field: "body", kind: "set", value: await bodyOf(value) };
    case "state":
      if (value !== "open" && value !== "closed") throw new Error(`--state takes open or closed, not ${value}.`);
      return { field: "state", kind: "set", value };
    case "status":
      return { field: "status", kind: "set", value: { project: context.statusProject(), name: value } };
    case "labels":
      return { field: "labels", kind: spec.kind, value: named(context, "label", null, value, []) };
    case "projects":
    case "assignees": {
      const kind = spec.field === "projects" ? "project" : "person";
      const current = context.current[spec.field];
      if (spec.kind === "set") return { field: spec.field, kind: "set", value: value === "none" ? null : named(context, kind, null, value, current) };
      return { field: spec.field, kind: spec.kind, value: named(context, kind, null, value, current) };
    }
    case "blockers":
      return { field: "blockers", kind: spec.kind, value: blockerOf(context, value) };
    case "milestone": {
      if (value === "none") return { field: "milestone", kind: "set", value: null };
      if (context.tracker === "linear" && context.milestoneParent === null) throw new Error(`Each Linear milestone belongs to a Project, and ${context.who} is in none.`);
      return { field: "milestone", kind: "set", value: named(context, "milestone", context.milestoneParent, value, context.current.milestone === null ? [] : [context.current.milestone]) };
    }
    case "priority": {
      const priority = priorities.findIndex((name) => name === value);
      if (priority === -1) throw new Error(`--priority takes ${new Intl.ListFormat("en", { type: "disjunction" }).format(priorities)}, not ${value}.`);
      return { field: "priority", kind: "set", value: priority };
    }
    case "due_date":
      return { field: "due_date", kind: "set", value: value === "none" ? null : value };
  }
}

/** The GitHub Project of a status of the Issue: the Project of `--status-project`, or its one Project. A Linear Issue has its status in no Project. */
function statusProjectOf({ tracker, key, values }: StoredIssue, name: string | undefined): Named | null {
  if (tracker === "linear") {
    if (name !== undefined) throw new Error("--status-project is not for a Linear Issue, which has its status in no Project.");
    return null;
  }
  const projects = values.status.flatMap(({ project }) => (project === null ? [] : [project]));
  if (name !== undefined) {
    const project = projects.find((each) => each.name === name);
    if (project === undefined) throw new Error(`${key} is in no GitHub Project "${name}".`);
    return project;
  }
  const [only, ...others] = projects;
  if (only === undefined) throw new Error(`${key} is in no GitHub Project, so it has no status.`);
  if (others.length > 0) throw new Error(`${key} is in ${projects.length} GitHub Projects: ${projects.map((project) => project.name).join(", ")}. Name one with --status-project.`);
  return only;
}

/** The line of a write: what it changes, and its outcome with the reason, or `pending`. A done create names its new Issue. */
function writeLine(db: Database, repos: ConfigRepos, write: Write): string {
  const issue = write.issue_id === null ? undefined : readIssueValues(db, write.issue_id);
  const subject = write.field === "issue" || issue === undefined ? writeText(write) : `${issue.key} ${writeText(write)}`;
  if (write.outcome === null) return `${subject}: pending`;
  if (write.outcome !== "done") return `${subject}: ${write.outcome}: ${write.reason}`;
  if (write.field !== "issue" || issue === undefined) return `${subject}: done`;
  const url = findIssues(db, issue.key, repos).find(({ id }) => id === issue.id)?.url;
  return `${subject}: done as ${issue.key}${url === undefined ? "" : ` ${url}`}`;
}

/** Why telemetry cannot send a write now, or undefined while it can. */
function stopReason(state: TelemetryState): string | undefined {
  if (state.kind === "failed") return `Telemetry does not run (${state.reason}). Its log is ${state.log}.`;
  if (state.kind === "other-build") return "Telemetry of another build runs, and not telemetry of this build. Stop it with lander telemetry stop.";
  return undefined;
}

/** Whether telemetry cannot run: the reason, or undefined while it can. */
type Stopped = () => string | undefined;

/** Makes sure that telemetry runs, as the board does, runs `work` with the reason that telemetry cannot run, and ends the watch after it. */
async function withTelemetry(telemetry: TelemetryWatch, work: (stopped: Stopped) => Promise<number>): Promise<number> {
  let reason: string | undefined;
  const end = telemetry((state) => {
    reason = stopReason(state);
  });
  try {
    return await work(() => reason);
  } finally {
    end();
  }
}

/** Waits until `ready` gives a value, and gives it, or gives undefined as soon as telemetry cannot run. */
async function until<T>(stopped: Stopped, ready: () => T | undefined): Promise<T | undefined> {
  for (;;) {
    const value = ready();
    if (value !== undefined || stopped() !== undefined) return value;
    await Bun.sleep(100);
  }
}

/**
 * Waits until each write settles. Prints one line for each write, and gives 0 when each one is done. Telemetry that cannot run ends the
 * wait with the reason, and the writes stay pending, so telemetry sends them when it runs.
 */
async function settle(db: Database, repos: ConfigRepos, stopped: Stopped, ids: readonly number[]): Promise<number> {
  const settled = await until(stopped, () => {
    const writes = readWrites(db, { ids });
    return writes.every((write) => write.outcome !== null) ? writes : undefined;
  });
  for (const write of settled ?? readWrites(db, { ids })) console.log(writeLine(db, repos, write));
  if (settled === undefined) console.error(`${stopped()} So the writes stay pending until telemetry of this build runs.`);
  return settled !== undefined && settled.every((write) => write.outcome === "done") ? 0 : 1;
}

/** `lander issue edit <issue> <change>...`: one write for each change flag, all or none. */
async function edit(control: Control, telemetry: TelemetryWatch, reference: string, flags: Flags): Promise<number> {
  const { db, config } = control;
  const issue = readIssueValues(db, findIssue(db, reference, config.repos).id);
  if (flags.others.has("--status-project") && !flags.changes.some(({ flag }) => flag === "--status")) throw new Error("--status-project names the Project of --status, so give --status too.");
  const context: Context = {
    db,
    repos: config.repos,
    tracker: issue.tracker,
    source: issue.source,
    who: issue.key,
    options: readOptions(db, issue.tracker, issue.source),
    current: issue.values,
    statusProject: () => statusProjectOf(issue, flags.others.get("--status-project")),
    milestoneParent: issue.tracker === "linear" ? (issue.values.projects[0]?.id ?? null) : null,
  };
  const changes: Change[] = [];
  for (const given of flags.changes) changes.push(await changeOf(context, given));
  const now = control.now();
  const ids = db.transaction(() => changes.map((change) => addEdit(db, issue, change, now))).immediate();
  return withTelemetry(telemetry, (stopped) => settle(db, config.repos, stopped, ids));
}

/** The GitHub repository or Linear team of the Repo for a create: the one of `--source`, or the one source of the Repo. */
function targetOf(repos: Config["repos"], repoName: string, source: string | undefined): CreateTarget {
  const repo = repos.find(({ name }) => name === repoName);
  if (repo === undefined) throw new Error(`config.toml has no Repo with the name ${repoName}. The name of a Repo is the last part of its path.`);
  const sources = [...repo.github.map((each) => ({ tracker: "github" as const, source: each })), ...repo.linear.map((each) => ({ tracker: "linear" as const, source: each }))];
  const found = source === undefined ? sources : sources.filter((each) => each.source.toLowerCase() === source.toLowerCase());
  const [only, ...others] = found;
  if (only === undefined) throw new Error(`The Repo ${repo.name} has no GitHub repository or Linear team${source === undefined ? "" : ` ${source}`} in config.toml.`);
  if (others.length > 0) throw new Error(`The Repo ${repo.name} has ${found.length} sources: ${found.map((each) => each.source).join(", ")}. Name one with --source.`);
  return { repo: repo.name, ...only };
}

/** The flags that `lander issue new` does not take: a state, a blocker, and each remove. */
function notForNew({ flag }: Given): boolean {
  const { field, kind } = changeFlags[flag];
  return field === "state" || field === "blockers" || kind === "remove";
}

/** The fields of a new Issue with the change. */
function withChange(fields: Omit<NewIssue, "id">, change: Change): Omit<NewIssue, "id"> {
  switch (change.field) {
    case "title":
    case "body":
      return { ...fields, [change.field]: change.value };
    case "status":
      return { ...fields, status: change.value.name };
    case "labels":
      return { ...fields, labels: [...fields.labels, change.value] };
    case "projects":
    case "assignees":
      return { ...fields, [change.field]: change.kind === "set" ? (change.value === null ? [] : [change.value]) : [...fields[change.field], change.value] };
    case "milestone":
    case "priority":
    case "due_date":
      return { ...fields, [change.field]: change.value };
    case "state":
    case "blockers":
      // notForNew refuses these flags before they resolve.
      throw new Error(`lander issue new takes no ${change.field}.`);
  }
}

/** `lander issue new --repo <repo> [--source <source>] --title <title> [<change>...]`: one write that creates the Issue. */
async function create(control: Control, telemetry: TelemetryWatch, flags: Flags): Promise<number> {
  const { db, config } = control;
  const repo = flags.others.get("--repo");
  if (repo === undefined || !flags.changes.some(({ flag }) => flag === "--title")) {
    console.error(usageOf("issue"));
    return 1;
  }
  const refused = flags.changes.find(notForNew);
  if (refused !== undefined) throw new Error(`lander issue new takes no ${refused.flag}.`);
  const target = targetOf(config.repos, repo, flags.others.get("--source"));
  return withTelemetry(telemetry, async (stopped) => {
    // Telemetry writes the row of the Repo and its options on its first poll of the Repo, which a fresh install has not made yet.
    if ((await until(stopped, () => repoIdOf(db, target.repo))) === undefined) {
      console.error(`${stopped()} Telemetry has not read the Repo ${target.repo} yet, so Lander created nothing.`);
      return 1;
    }
    return createIn(control, target, flags, stopped);
  });
}

/** Resolves the change flags of `lander issue new` against the options of the target, adds the create, and waits until it settles. */
async function createIn(control: Control, target: CreateTarget, flags: Flags, stopped: Stopped): Promise<number> {
  const { db, config } = control;
  const context: Context = {
    db,
    repos: config.repos,
    tracker: target.tracker,
    source: target.source,
    who: "the new Issue",
    options: readOptions(db, target.tracker, target.source),
    current: { projects: [], assignees: [], milestone: null },
    statusProject: () => null,
    milestoneParent: null,
  };
  let fields: Omit<NewIssue, "id"> = { title: "", body: "", labels: [], assignees: [], milestone: null, projects: [], status: null, priority: null, due_date: null };
  // A Linear milestone is an option of the Project of the Issue, so the milestone resolves after the Project.
  const milestone = flags.changes.find(({ flag }) => flag === "--milestone");
  for (const given of flags.changes) if (given !== milestone) fields = withChange(fields, await changeOf(context, given));
  if (milestone !== undefined) {
    const milestoneParent = target.tracker === "linear" ? (fields.projects[0]?.id ?? null) : null;
    fields = withChange(fields, await changeOf({ ...context, milestoneParent }, milestone));
  }
  const id = addCreate(db, config.repos, target, fields, control.now());
  return settle(db, config.repos, stopped, [id]);
}

/**
 * `lander issue edit` and `lander issue new`: adds the writes of the user, makes sure that telemetry runs as the board does, and waits
 * until telemetry settles each write. Gives 0 when each write is done, and 1 when one is skipped or failed, when a flag is wrong, or when
 * telemetry cannot run.
 */
export async function issueCommand(control: Control, telemetry: TelemetryWatch, args: readonly string[]): Promise<number> {
  const [verb, first = "", ...rest] = args;
  const reference = verb === "edit" && !first.startsWith("--") ? first : undefined;
  const flags = reference !== undefined ? parseFlags(rest, ["--status-project"]) : verb === "new" ? parseFlags(args.slice(1), ["--repo", "--source"]) : undefined;
  if (flags === undefined || flags.changes.length === 0) {
    console.error(usageOf("issue"));
    return 1;
  }
  try {
    return reference !== undefined ? await edit(control, telemetry, reference, flags) : await create(control, telemetry, flags);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
