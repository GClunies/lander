import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import {
  type At,
  child,
  choice,
  type Field,
  fail,
  flag,
  isTable,
  list,
  optional,
  type Parsed,
  quoted,
  record,
  table,
  text,
  withDefault,
} from "./field.ts";
import { branchPrefix } from "./branch-prefix.ts";
import { userGates } from "./gates.ts";

const harnessName = choice(["flywheel", "claude", "openai"]);
export type HarnessName = Parsed<typeof harnessName>;
/** The name of each harness that Lander knows, in the order of the config. */
export const harnessNames = harnessName.options;

/** The Trackers of an Issue. Each one is also a key of each Repo of the config. */
export type TrackerName = "github" | "linear";

/** An absolute path of a folder of the Mac. */
export type AbsolutePath = string & { readonly __brand: "AbsolutePath" };
/** The name of a skill of a harness, for example "grilling". */
export type SkillName = string & { readonly __brand: "SkillName" };
/** The command of a harness as the user wrote it in the config, for example "claude --model fable --permission-mode auto". */
export type Command = string & { readonly __brand: "Command" };

const commandText = text('a command that starts the harness, for example "claude --model fable"');
const command: Field<Command> = { form: commandText.form, parse: (value, at) => commandText.parse(value, at) as Command };

/** The command of each harness when `config.toml` gives none: the program of the harness, with no flag. */
const defaultCommand = { flywheel: "flywheel", claude: "claude", openai: "codex" } as Record<HarnessName, Command>;

const skillName = text('the name of a skill, for example "grilling"');
const skill = optional<Field<SkillName>>({ form: skillName.form, parse: (value, at) => skillName.parse(value, at) as SkillName });

/** The writing skill of Lander, `skills/lander-writing/SKILL.md`. It is the writing skill of a harness whose `writing_skill` has no value. */
export const landerWriting = "lander-writing" as SkillName;
const writingSkill: Field<SkillName> = { form: skill.form, parse: (value, at) => skill.parse(value, at) ?? landerWriting };

/** A folder of the Mac: an absolute path, or a path in the home folder. */
const folder: Field<AbsolutePath> = {
  form: 'an absolute path, or a path that starts with "~/", for example "~/repos/data"',
  parse(value, at) {
    if (typeof value === "string" && value.startsWith("/")) return resolve(value) as AbsolutePath;
    if (typeof value === "string" && value.startsWith("~/")) return join(homedir(), value.slice(2)) as AbsolutePath;
    return fail(at, folder.form);
  },
};

const title: Field<RegExp> = {
  form: 'a regular expression, for example "^fix"',
  parse(value, at) {
    if (typeof value !== "string") return fail(at, title.form);
    try {
      return new RegExp(value);
    } catch {
      return fail(at, title.form);
    }
  },
};

const team: Field<string> = {
  form: 'a GitHub team as "org/team", for example "crexi/data-eng"',
  parse: (value, at) => (typeof value === "string" && /^[\w.-]+\/[\w.-]+$/.test(value) ? value : fail(at, team.form)),
};

const githubRepository: Field<string> = {
  form: 'a GitHub repository as "owner/name", for example "crexi/data"',
  parse: (value, at) => (typeof value === "string" && /^[\w.-]+\/[\w.-]+$/.test(value) ? value : fail(at, githubRepository.form)),
};

const linearTeam: Field<string> = {
  form: 'the key of a Linear team, for example "DATA"',
  parse: (value, at) => (typeof value === "string" && /^[A-Z0-9]+$/.test(value) ? value : fail(at, linearTeam.form)),
};

const repoList = list(
  table({
    path: folder,
    github: withDefault(list(githubRepository, 'a list of GitHub repositories, for example github = ["crexi/data"]'), []),
    linear: withDefault(list(linearTeam, 'a list of Linear team keys, for example linear = ["DATA"]'), []),
  }),
  'a list of Repos, for example repos = [{ path = "~/repos/data" }]',
);

/** A Repo of the user, with the name of its folder, which is the name of the Repo on the board. */
export type RepoEntry = Parsed<typeof repoList>[number] & { name: string };

/** The label of the Rex session of the Repo, where each tab of its agents opens: its first GitHub repository, or its name when it has none. */
export function rexSessionOf(repo: Pick<RepoEntry, "name" | "github">): string {
  return repo.github[0] ?? repo.name;
}

/** The owner of the Repo, which the board groups it under: the owner part of its first GitHub repository, or null when it has none. */
export function ownerOf(repo: Pick<RepoEntry, "github">): string | null {
  return repo.github[0]?.split("/")[0] ?? null;
}

/**
 * The Repos of the user. Each Repo has its own folder name, and each GitHub repository and each Linear team belongs
 * to one Repo, so each Issue belongs to one Repo.
 */
const repos: Omit<typeof repoList, "parse"> & Field<RepoEntry[]> = {
  ...repoList,
  parse(value, at) {
    const parsed = repoList.parse(value, at).map((repo) => ({ name: basename(repo.path), ...repo }));
    const taken = new Set<string>();
    const claim = (owner: string, key: At, form: string) => {
      if (taken.has(owner)) fail(key, form);
      taken.add(owner);
    };
    parsed.forEach((repo, index) => {
      const entry = child(at, index);
      claim(`folder ${repo.name}`, child(entry, "path"), "a folder whose name no other Repo has, because the board shows each Repo by the name of its folder");
      repo.github.forEach((name, item) => {
        claim(`github ${name.toLowerCase()}`, child(child(entry, "github"), item), "a GitHub repository that no other Repo names, because each Issue belongs to one Repo");
      });
      repo.linear.forEach((key, item) => {
        claim(`linear ${key}`, child(child(entry, "linear"), item), "a Linear team that no other Repo names, because each Issue belongs to one Repo");
      });
    });
    return parsed;
  },
};

const matchers = {
  title,
  team,
  author: text('a GitHub login, for example "octocat"'),
  paths: list(text('a glob, for example "models/**"'), 'a list of one or more globs, for example paths = ["models/**"]', 1),
};
type Matchers = typeof matchers;
type Rule = { [K in keyof Matchers]: { match: K } & { [M in K]: Parsed<Matchers[K]> } }[keyof Matchers];

function isMatcher(key: string | undefined): key is keyof Matchers {
  return key !== undefined && Object.hasOwn(matchers, key);
}

/** A review queue rule matches one thing of a PR: its title, a team that it asks for review, its author, or its changed paths. */
const rule: Field<Rule> & { fields: Matchers } = {
  form: `a table with one of the keys ${quoted(Object.keys(matchers))}, for example { title = "^fix" }`,
  fields: matchers,
  parse(value, at) {
    if (!isTable(value)) return fail(at, rule.form);
    const [key, ...others] = Object.keys(value);
    if (others.length > 0 || !isMatcher(key)) return fail(at, rule.form);
    return { match: key, [key]: matchers[key].parse(value[key], child(at, key)) } as Rule;
  },
};

const agent = table({
  harness: withDefault(harnessName, "flywheel"),
  auto_resume: withDefault(flag, true),
  branch_prefix: withDefault(branchPrefix, "lander/"),
});

/** A time of day as minutes after midnight on the clock of the Mac. */
function minutes(hour: string | undefined, minute: string | undefined): number {
  return Number(hour) * 60 + Number(minute);
}

/** The time of day when Lander sends no notification. `from` can be after `to`, for a quiet time past midnight. */
const quietTime: Field<{ from: number; to: number }> = {
  form: 'a time range as "HH:MM-HH:MM" on the clock of the Mac, for example "22:00-07:00"',
  parse(value, at) {
    const match = typeof value === "string" ? /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/.exec(value) : null;
    return match === null ? fail(at, quietTime.form) : { from: minutes(match[1], match[2]), to: minutes(match[3], match[4]) };
  },
};

/** A time in whole minutes, at least one minute. */
const wholeMinutes: Field<number> = {
  form: "a whole number of minutes, 1 or more, for example 5",
  parse: (value, at) => (typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : fail(at, wholeMinutes.form)),
};

/** Each column of the board after the ID and the title, which always show. */
export const columnNames = ["phase", "status", "estimate", "blockers", "pr", "agent", "updated", "assignees", "labels"] as const;
export type ColumnName = (typeof columnNames)[number];

/** The columns of the board from left to right, each at most one time. An empty list shows only the ID and the title. */
const columns: Field<readonly ColumnName[]> = {
  form: `a list of columns from ${quoted(columnNames)}, for example columns = ["phase", "status"]`,
  parse(value, at) {
    if (!Array.isArray(value)) return fail(at, columns.form);
    return value.map((entry, index) => {
      const name = columnNames.find((column) => column === entry) ?? fail(child(at, index), `one of ${quoted(columnNames)}, not ${JSON.stringify(entry)}`);
      return value.indexOf(name) === index ? name : fail(child(at, index), `a column that the list does not have yet, not "${name}" again`);
    });
  },
};

const shortName = text('a short name for the status, for example "In Review"');

/** The short name of a Linear status in the list of the board, by the name of the status in Linear, for each Linear team. */
const statusNames: Field<ReadonlyMap<string, string>> = {
  form: 'a table with a short name for each Linear status, for example { "Waiting for QA" = "QA" }',
  parse(value, at) {
    const raw = value === undefined ? {} : isTable(value) ? value : fail(at, statusNames.form);
    return new Map(Object.entries(raw).map(([status, name]) => [status, shortName.parse(name, child(at, JSON.stringify(status)))]));
  },
};

/** The keys of `~/.config/lander/config.toml`, the choices of the user. */
export const userFile = table(
  {
    agent,
    harness: record(harnessName, (name) =>
      table({
        command: withDefault(command, defaultCommand[name]),
        work_skill: skill,
        qa_skill: skill,
        review_skill: skill,
        writing_skill: writingSkill,
      }),
    ),
    notifications: table({
      channel: withDefault(choice(["macos", "none"]), "macos"),
      quiet_time: optional(quietTime),
    }),
    gates: userGates,
    review_queue: table({
      enabled: withDefault(flag, true),
      only_matching: withDefault(flag, false),
      rules: withDefault(list(rule, 'a list of rules, for example rules = [{ title = "^fix" }]'), []),
    }),
    repos: withDefault(repos, []),
    board: table({ columns: withDefault(columns, ["phase", "status", "estimate", "blockers", "pr", "agent", "updated"]) }),
    linear: table({ status_names: statusNames }),
    theme: withDefault(choice(["lander", "system"]), "lander"),
    release_check_minutes: withDefault(wholeMinutes, 5),
  },
  { mission: "agent" }, // terminology: keep, the old key that the error names
);
