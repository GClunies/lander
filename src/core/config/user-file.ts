import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import {
  type At,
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

const harnessName = choice(["flywheel", "claude", "openai"]);
export type HarnessName = Parsed<typeof harnessName>;

const skill = optional(text('the name of a skill, for example "grilling"'));

/** A folder of the Mac: an absolute path, or a path in the home folder. */
const folder: Field<string> = {
  form: 'an absolute path, or a path that starts with "~/", for example "~/repos/data"',
  parse(value, at) {
    if (typeof value === "string" && value.startsWith("/")) return resolve(value);
    if (typeof value === "string" && value.startsWith("~/")) return join(homedir(), value.slice(2));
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
type RepoEntry = Parsed<typeof repoList>[number] & { name: string };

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

/** The keys of `~/.config/lander/config.toml`, the choices of the user. */
export const userFile = table({
  mission: table({ harness: withDefault(harnessName, "flywheel") }),
  chat: table({
    harness: optional(harnessName),
    height_percent: withDefault(integer(10, 90), 30),
  }),
  harness: record(
    harnessName,
    table({ plan_skill: skill, work_skill: skill, qa_skill: skill, review_skill: skill, writing_skill: skill }),
  ),
  review_queue: table({
    enabled: withDefault(flag, true),
    only_matching: withDefault(flag, false),
    rules: withDefault(list(rule, 'a list of rules, for example rules = [{ title = "^fix" }]'), []),
  }),
  repos: withDefault(repos, []),
});
