import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  child,
  choice,
  type Field,
  fail,
  flag,
  integer,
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
import { userGates } from "./gates.ts";

const harnessName = choice(["flywheel", "claude", "openai"]);
export type HarnessName = Parsed<typeof harnessName>;

/** An absolute path of a folder of the Mac. */
export type AbsolutePath = string & { readonly __brand: "AbsolutePath" };
/** The name of a skill of a harness, for example "grilling". */
export type SkillName = string & { readonly __brand: "SkillName" };
/** The command of a harness as the user wrote it in the config, for example "claude --model fable --permission-mode auto". */
export type Command = string & { readonly __brand: "Command" };

const commandText = text('a command that starts the harness, for example "claude --model fable"');
const command: Field<Command> = { form: commandText.form, parse: (value, at) => commandText.parse(value, at) as Command };

/** The command of each harness when `config.toml` gives none: the program of the harness, with no flag. */
export const defaultCommand = { flywheel: "flywheel", claude: "claude", openai: "codex" } as Record<HarnessName, Command>;

const skillName = text('the name of a skill, for example "grilling"');
const skill = optional<Field<SkillName>>({ form: skillName.form, parse: (value, at) => skillName.parse(value, at) as SkillName });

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

const maxAutoMissions = integer(1, 100);

const missionKeys = table({
  harness: withDefault(harnessName, "flywheel"),
  auto_resume: withDefault(flag, true),
  auto_start_label: optional(text('the name of a label, for example "lander"')),
  max_auto_missions: optional(maxAutoMissions),
});

/** The keys of `[mission]`. A label for auto missions comes with a limit of auto missions. */
type MissionKeys = Omit<Parsed<typeof missionKeys>, "auto_start_label" | "max_auto_missions"> &
  ({ auto_start_label: string; max_auto_missions: number } | { auto_start_label: undefined; max_auto_missions: number | undefined });

const mission: Field<MissionKeys> & { fields: typeof missionKeys.fields } = {
  ...missionKeys,
  parse(value, at) {
    const { auto_start_label, max_auto_missions, ...keys } = missionKeys.parse(value, at);
    if (auto_start_label === undefined) return { ...keys, auto_start_label, max_auto_missions };
    if (max_auto_missions === undefined) {
      return fail(child(at, "max_auto_missions"), `${maxAutoMissions.form}, because ${child(at, "auto_start_label").key} has a value`);
    }
    return { ...keys, auto_start_label, max_auto_missions };
  },
};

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

/** The keys of `~/.config/lander/config.toml`, the choices of the user. */
export const userFile = table({
  mission,
  chat: table({
    harness: optional(harnessName),
    command: optional(command),
    height_percent: withDefault(integer(10, 90), 30),
  }),
  harness: record(harnessName, (name) =>
    table({
      command: withDefault(command, defaultCommand[name]),
      plan_skill: skill,
      work_skill: skill,
      qa_skill: skill,
      review_skill: skill,
      writing_skill: skill,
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
  repos: withDefault(list(table({ path: folder }), 'a list of Repos, for example repos = [{ path = "~/repos/data" }]'), []),
});
