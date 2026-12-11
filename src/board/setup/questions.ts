import setupSkill from "../../../skills/lander-setup/SKILL.md" with { type: "text" };
import { ConfigError } from "../../core/config/field.ts";
import { checkRepoFolder } from "../../core/config/load.ts";
import { checkText, type Setting, toml } from "../../core/config/settings.ts";
import { folderName, type SharedSkill } from "../../core/config/skills.ts";
import { type AbsolutePath, defaultCommand, type HarnessName, type SkillName, userFile } from "../../core/config/user-file.ts";
import { setupFor } from "../../harness/adapters.ts";
import type { CommandOption } from "../../harness/setup.ts";
import { skillFindings } from "../../telemetry/doctor.ts";

/** One item of the setup skill: the key of `config.toml` that its question sets, and the help of the question. */
type Item = { readonly key: string; readonly help: string };

/** The questions of `skills/lander-setup/SKILL.md`, in order. Each list item of its Questions section is "`key`: help". */
export function itemsOf(markdown: string): Item[] {
  const [, section = ""] = markdown.split(/^## Questions$/m);
  return section
    .split("\n")
    .filter((line) => line.startsWith("- "))
    .map((line) => {
      const [, key, help] = /^- `([^`]+)`: (.+)$/.exec(line) ?? [];
      if (key === undefined || help === undefined) throw new Error(`skills/lander-setup/SKILL.md: a question is "- \`key\`: help", not "${line}".`);
      return { key, help };
    });
}

/** A fact that loads: it loads, it loaded, or its read failed with the reason. */
type Loaded<T> = { readonly kind: "loading" } | { readonly kind: "ready"; readonly value: T } | { readonly kind: "failed"; readonly error: string };

/** A fact that the options of a question need: the shared skills, the GitHub repositories of the git remotes of a folder, the labels of GitHub repositories, or the Linear teams. */
export type Need =
  | { readonly kind: "skills" }
  | { readonly kind: "remotes"; readonly folder: AbsolutePath }
  | { readonly kind: "labels"; readonly repositories: readonly string[] }
  | { readonly kind: "teams" };

/** A fact that the setup reads: the shared skills, or a list of names. */
export type Fact = Loaded<readonly string[] | readonly SharedSkill[]>;

/** The facts that the setup read, by the key of their need. */
export type Facts = ReadonlyMap<string, Fact>;

/** The key of a need in the facts. */
export function factKey(need: Need): string {
  if (need.kind === "remotes") return `remotes ${need.folder}`;
  return need.kind === "labels" ? `labels ${need.repositories.join(" ")}` : need.kind;
}

/** One option of a list question: what it shows, and the text that it gives the key, as the config menu takes it. */
type Option = { readonly label: string; readonly text: string };

type Ask =
  | { readonly kind: "list"; readonly options: readonly Option[] }
  | { readonly kind: "text"; readonly check: (text: string) => Promise<string | undefined>; readonly folder: boolean };

/** One question of the setup. */
export type Question = {
  readonly id: string;
  /** The key of `config.toml` that the question sets, with the part of the value that it asks for, for example "harness.claude.command · model". */
  readonly title: string;
  readonly help: string;
  readonly ask: Ask;
  /** The current value: the option that the list selects first, or the text that `enter` on an empty input keeps. */
  readonly current: string;
  /** The answer of the user, or else the current value. */
  readonly answer: string;
  /** The lines under the question for an answer, for example the command that the answers give. */
  readonly notes: (answer: string) => readonly string[];
  /** A fact that the options need and that did not load. */
  readonly needs: Need | undefined;
};

/** What the questions read: the keys of `config.toml`, and the same keys with the texts of the answers so far. */
export type Draft = { readonly settings: Setting[]; with(texts: ReadonlyMap<string, string>): Setting[] };

type Step = {
  setting(key: string): Setting;
  /** Gives the key a new text. A text equal to the current text of the key changes nothing. */
  set(key: string, text: string): void;
  /** Adds the question, and gives its answer. */
  ask(question: Omit<Question, "answer" | "notes" | "needs"> & Partial<Pick<Question, "notes" | "needs">>): string;
  fact<T>(need: Need): Loaded<T> | undefined;
};

const own = "a command of my own";
const no = "no";
const yes = "yes";

/** The options, with the current value last when no option has it. */
function list(options: readonly Option[], current: string): readonly Option[] {
  return current === "" || options.some(({ text }) => text === current) ? options : [...options, { label: current, text: current }];
}

const each = (values: readonly string[]): Option[] => values.map((text) => ({ label: text, text }));

/** Asks for the key, and gives the key the answer. */
function askKey(step: Step, question: Parameters<Step["ask"]>[0]): string {
  const answer = step.ask(question);
  step.set(question.id, answer);
  return answer;
}

/** A key with a fixed set of values: its options come from the typed definition of the key. An empty option gives the key no value, so it gets its default. */
function choice(step: Step, { key, help }: Item): void {
  const setting = step.setting(key);
  const options = setting.options.map((text) => ({ label: text === "" ? "default" : text, text }));
  askKey(step, { id: key, title: key, help, ask: { kind: "list", options }, current: setting.text });
}

function missionHarness(step: Step): HarnessName {
  return step.setting("mission.harness").text as HarnessName;
}

/** Each combination of the values of the options: undefined for the default of the harness. */
function combinations(options: readonly CommandOption[]): (string | undefined)[][] {
  return options.reduce<(string | undefined)[][]>((all, option) => all.flatMap((values) => [undefined, ...option.values].map((value) => [...values, value])), [[]]);
}

/**
 * The questions of a command: the program or a command of my own, then one question for each option of the harness. The command is the
 * program with the flag and the value of each option that is not the default of the harness, so the setup adds no other flag.
 */
function command(step: Step, help: string, key: string, program: string, options: readonly CommandOption[]): void {
  const build = (values: readonly (string | undefined)[]) =>
    [program, ...options.flatMap(({ flag }, at) => (values[at] === undefined ? [] : [flag, values[at]]))].join(" ");
  const current = step.setting(key).text || program;
  const match = combinations(options).find((values) => build(values) === current);
  const first = step.ask({
    id: key,
    title: key,
    help,
    ask: { kind: "list", options: [{ label: program, text: program }, { label: own, text: own }] },
    current: match === undefined ? own : program,
    notes: (answer) => (answer === own ? [] : [`The command: ${build(match ?? [])}`]),
  });
  if (first === own) {
    const text = step.ask({
      id: `${key} · own`,
      title: `${key} · ${own}`,
      help: "Give the command as the shell runs it, with your flags and variables.",
      ask: { kind: "text", check: async (text) => checkText(step.setting(key), text), folder: false },
      current,
    });
    if (text !== current) step.set(key, text);
    return;
  }
  const values: (string | undefined)[] = [];
  for (const [at, option] of options.entries()) {
    const before = [...values];
    const answer = step.ask({
      id: `${key} · ${option.kind}`,
      title: `${key} · ${option.kind}`,
      help: `The ${option.kind} of the harness, with the flag ${option.flag}.`,
      ask: { kind: "list", options: [{ label: "the default of the harness", text: "" }, ...each(option.values)] },
      current: match?.[at] ?? "",
      notes: (text) => [`The command: ${build([...before, text === "" ? undefined : text, ...(match ?? []).slice(at + 1)])}`],
    });
    values.push(answer === "" ? undefined : answer);
  }
  // A command equal to the current command changes nothing, also when the key has no value and the command is the program.
  if (build(values) !== current) step.set(key, build(values));
}

/**
 * A skill key of the mission harness. The options are the skills of the shared skill folders. The lines under the list give the fault and
 * its repair when the harness does not read the folder of the skill, or the note when it reads that folder only through a folder of its own.
 */
function skill(name: string): Asker {
  return (step, { help }) => {
    const harness = missionHarness(step);
    const key = `harness.${harness}.${name}`;
    const found = step.fact<readonly SharedSkill[]>({ kind: "skills" });
    const shared = found?.kind === "ready" ? found.value : [];
    const options = [...new Set(shared.map((s) => s.name))].map((skillName) => ({
      label: `${skillName}  ${shared.filter((s) => s.name === skillName).map(folderName).join(", ")}`,
      text: skillName,
    }));
    const current = step.setting(key).text;
    askKey(step, {
      id: key,
      title: key,
      help,
      ask: { kind: "list", options: list([{ label: "no skill", text: "" }, ...options], current) },
      current,
      needs: found === undefined || found.kind === "loading" ? { kind: "skills" } : undefined,
      notes: (answer) => [
        ...(found?.kind === "failed" ? [`Lander cannot read the shared skill folders: ${found.error}`] : []),
        ...findingLines(skillFindings(harness, key, answer === "" ? undefined : (answer as SkillName), shared)),
      ],
    });
  };
}

/** The lines of the findings of a skill: each fault with its repair, and each note with its check and its repair. */
function findingLines({ faults, notes }: ReturnType<typeof skillFindings>): string[] {
  return [
    ...faults.flatMap(({ fault, repair }) => [fault, `Repair: ${repair}`]),
    ...notes.flatMap(({ note, check, repair }) => [`Note: ${note}`, `Check: ${check}`, `Repair: ${repair}`]),
  ];
}

/** A list of steps in the range of an integer key, with its current value. */
function steps(values: readonly number[]): Asker {
  return (step, { key, help }) => {
    const current = step.setting(key).text;
    askKey(step, { id: key, title: key, help, ask: { kind: "list", options: list(each(values.map(String)), current) }, current });
  };
}

const hours = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, "0")}:00`);

/** The quiet time as two lists of times, with "no quiet time" first. Lander asks for it only when it sends notifications. */
function quietTime(step: Step, { key, help }: Item): void {
  if (step.setting("notifications.channel").text === "none") return;
  const current = step.setting(key).text;
  const [from = "", to = ""] = current === "" ? [] : current.split("-");
  const start = step.ask({ id: `${key} · from`, title: `${key} · from`, help, ask: { kind: "list", options: list([{ label: "no quiet time", text: "" }, ...each(hours)], from) }, current: from });
  if (start === "") {
    step.set(key, "");
    return;
  }
  const end = step.ask({ id: `${key} · to`, title: `${key} · to`, help: "The end of the quiet time.", ask: { kind: "list", options: list(each(hours), to) }, current: to });
  step.set(key, `${start}-${end}`);
}

/** A Repo as the TOML of `config.toml` holds it. */
type RawRepo = { path?: string; github?: string[]; linear?: string[] };

/** The Repos of the draft, from the text of the key `repos`, which the setup and the loader write as TOML. */
function rawRepos(step: Step): RawRepo[] {
  const { value }: { value?: RawRepo[] } = Bun.TOML.parse(`value = ${step.setting("repos").text}`);
  return value ?? [];
}

/** The label of auto missions: the labels of the GitHub repositories of the Repos, with "no label" first. */
function startLabel(step: Step, { key, help }: Item): void {
  const repositories = [...new Set(rawRepos(step).flatMap((repo) => repo.github ?? []))].sort();
  const need: Need = { kind: "labels", repositories };
  const found = repositories.length === 0 ? undefined : step.fact<readonly string[]>(need);
  const current = step.setting(key).text;
  askKey(step, {
    id: key,
    title: key,
    help,
    ask: { kind: "list", options: list([{ label: "no label", text: "" }, ...each(found?.kind === "ready" ? found.value : [])], current) },
    current,
    needs: repositories.length > 0 && (found === undefined || found.kind === "loading") ? need : undefined,
    notes: () => (found?.kind === "failed" ? [`Lander cannot read the labels: ${found.error}`] : []),
  });
}

/** The folder of the path of a Repo, or undefined for a path that the check of the loader refuses. */
function folderOf(path: string): AbsolutePath | undefined {
  try {
    return userFile.fields.repos.item.fields.path.parse(path, { file: "config.toml", key: "repos.path" });
  } catch (error) {
    // A path that the check refuses has no folder, so the setup reads no git remote for it.
    if (!(error instanceof ConfigError)) throw error;
    return undefined;
  }
}

/** The options of a list of names: each name, then all of them when there is more than one, then none. */
function picks(names: readonly string[], none: string): Option[] {
  const all = names.length > 1 ? [{ label: names.join(", "), text: toml(names) }] : [];
  return [...names.map((name) => ({ label: name, text: toml([name]) })), ...all, { label: none, text: "[]" }];
}

/** A list question whose options come from a fact: the GitHub repositories of the git remotes, or the Linear teams. */
function factList(step: Step, question: { id: string; help: string; need: Need | undefined; none: string; current: readonly string[]; what: string }): string[] {
  const found = question.need === undefined ? undefined : step.fact<readonly string[]>(question.need);
  const current = toml(question.current);
  const answer = step.ask({
    id: question.id,
    title: question.id,
    help: question.help,
    ask: { kind: "list", options: list(picks(found?.kind === "ready" ? found.value : [], question.none), current) },
    current,
    needs: found === undefined || found.kind === "loading" ? question.need : undefined,
    notes: () => (found?.kind === "failed" ? [`Lander cannot read ${question.what}: ${found.error}`] : []),
  });
  const { value }: { value?: string[] } = Bun.TOML.parse(`value = ${answer}`);
  return value ?? [];
}

type RepoAsker = (step: Step, item: Item, repo: RawRepo, at: number) => void;

const repoAskers: Record<string, RepoAsker> = {
  "repos.path": (step, { help }, repo, at) => {
    repo.path = step.ask({
      id: `repos[${at}].path`,
      title: `repos[${at}].path`,
      help,
      ask: { kind: "text", check: async (text) => (await checkRepoFolder(text)).fault, folder: true },
      current: repo.path ?? "",
    });
  },
  "repos.github": (step, { help }, repo, at) => {
    const folder = folderOf(repo.path ?? "");
    const need: Need | undefined = folder === undefined ? undefined : { kind: "remotes", folder };
    repo.github = factList(step, { id: `repos[${at}].github`, help, need, none: "no GitHub repository", current: repo.github ?? [], what: "the git remotes" });
  },
  "repos.linear": (step, { help }, repo, at) => {
    const uses = step.ask({
      id: `repos[${at}].linear · uses`,
      title: `repos[${at}].linear`,
      help: "Does the Repo take Issues from Linear?",
      ask: { kind: "list", options: each([no, yes]) },
      current: (repo.linear ?? []).length > 0 ? yes : no,
    });
    const need: Need = { kind: "teams" };
    repo.linear = uses === no ? [] : factList(step, { id: `repos[${at}].linear`, help, need, none: "no Linear team", current: repo.linear ?? [], what: "the Linear teams" });
  },
};

/** The questions of each Repo, in the order of the `repos` items of the skill, then a question that adds one more Repo. */
function repos(step: Step, repoItems: readonly Item[]): void {
  const entries = rawRepos(step);
  const before = toml(entries);
  const askRepo = (repo: RawRepo, at: number) => {
    for (const item of repoItems) {
      const asker = repoAskers[item.key];
      if (asker === undefined) throw new Error(`skills/lander-setup/SKILL.md names ${item.key}, and the setup has no question for it.`);
      asker(step, item, repo, at);
    }
  };
  entries.forEach(askRepo);
  for (let at = entries.length; step.ask({ id: `repos[${at}] · add`, title: "repos", help: "Add a Repo to the board?", ask: { kind: "list", options: each([no, yes]) }, current: no }) === yes; at += 1) {
    const repo: RawRepo = {};
    entries.push(repo);
    askRepo(repo, at);
  }
  // A Repo with an empty list has the default of the key, so the file keeps only the lists with a value.
  const after = toml(entries.map((repo) => Object.fromEntries(Object.entries(repo).filter(([, value]) => !Array.isArray(value) || value.length > 0))));
  if (after !== before) step.set("repos", after);
}

type Asker = (step: Step, item: Item) => void;

/** The questions of each key that has no fixed set of values. A key of the skill with no asker here must have a fixed set of values. */
const askers: Record<string, Asker> = {
  "harness.<harness>.command": (step, { help }) => {
    const harness = missionHarness(step);
    command(step, help, `harness.${harness}.command`, defaultCommand[harness], setupFor(harness).mission);
  },
  "chat.command": (step, { help }) => {
    const harness = (step.setting("chat.harness").text || missionHarness(step)) as HarnessName;
    command(step, help, "chat.command", defaultCommand[harness], setupFor(harness).chat);
  },
  "chat.height_percent": steps([10, 20, 30, 40, 50, 60, 70, 80, 90]),
  "harness.<harness>.plan_skill": skill("plan_skill"),
  "harness.<harness>.work_skill": skill("work_skill"),
  "harness.<harness>.qa_skill": skill("qa_skill"),
  "harness.<harness>.review_skill": skill("review_skill"),
  "harness.<harness>.writing_skill": skill("writing_skill"),
  "notifications.quiet_time": quietTime,
  "mission.auto_start_label": startLabel,
  "mission.max_auto_missions": (step, item) => {
    if (step.setting("mission.auto_start_label").text !== "") steps([1, 2, 3, 4, 5, 10, 20, 50, 100])(step, item);
  },
  "review_queue.only_matching": (step, item) => {
    if (step.setting("review_queue.enabled").text !== "false") choice(step, item);
  },
  "review_queue.rules": (step, { key, help }) => {
    if (step.setting("review_queue.enabled").text === "false") return;
    const setting = step.setting(key);
    askKey(step, { id: key, title: key, help, ask: { kind: "text", check: async (text) => checkText(setting, text), folder: false }, current: setting.text });
  },
};

const items = itemsOf(setupSkill);

/**
 * The questions of the setup for the answers so far, by the ID of each question, and the text of each key that the answers change.
 * A question with no answer keeps the current value, so the list also holds each question after the last answer.
 */
export function walk(draft: Draft, facts: Facts, answers: ReadonlyMap<string, string>): { questions: Question[]; texts: Map<string, string> } {
  const texts = new Map<string, string>();
  const questions: Question[] = [];
  let settings = draft.settings;
  const step: Step = {
    setting(key) {
      const setting = settings.find((s) => s.key === key);
      if (setting === undefined) throw new Error(`config.toml has no key ${key}.`);
      return setting;
    },
    set(key, text) {
      if (step.setting(key).text === text) return;
      texts.set(key, text);
      settings = draft.with(texts);
    },
    ask({ notes = () => [], needs, ...question }) {
      const { ask } = question;
      const known = (text: string) => ask.kind === "text" || ask.options.some((option) => option.text === text);
      const current = known(question.current) ? question.current : ask.kind === "list" ? (ask.options[0]?.text ?? "") : question.current;
      const given = answers.get(question.id);
      const answer = given !== undefined && known(given) ? given : current;
      questions.push({ ...question, current, answer, notes, needs });
      return answer;
    },
    fact: <T>(need: Need) => facts.get(factKey(need)) as Loaded<T> | undefined,
  };
  for (const [at, item] of items.entries()) {
    const asker = askers[item.key];
    if (!item.key.startsWith("repos.")) (asker ?? choice)(step, item);
    else if (!items[at - 1]?.key.startsWith("repos.")) repos(step, items.filter(({ key }) => key.startsWith("repos.")));
  }
  return { questions, texts };
}
