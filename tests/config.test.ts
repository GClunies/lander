import { expect, test } from "bun:test";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { ConfigError, type Field } from "../src/core/config/field.ts";
import { gatesOf } from "../src/core/config/gates.ts";
import { kinds } from "../src/core/config/kinds.ts";
import { followConfig, loadConfig } from "../src/core/config/load.ts";
import { repoFile } from "../src/core/config/repo-file.ts";
import { rexSessionOf, userFile } from "../src/core/config/user-file.ts";
import { scratchFolder } from "./scratch.ts";

const docs = await Bun.file(`${import.meta.dir}/../docs/configuration.md`).text();

/** The TOML block of docs/configuration.md whose first line is `# <name>`. */
function docsExample(name: string): string {
  const blocks = [...docs.matchAll(/```toml\n([\s\S]*?)```/g)].map((match) => match[1] ?? "");
  const block = blocks.find((text) => text.startsWith(`# ${name}\n`));
  if (block === undefined) throw new Error(`docs/configuration.md has no example of ${name}`);
  return block;
}

/** Writes `config.toml` and the `.lander.toml` of one Repo in a new folder, and loads them. */
async function load(files: { config?: string; repo?: string }) {
  const root = scratchFolder("lander-config-");
  const config = files.config ?? '[[repos]]\npath = "<root>/repo"\n';
  await Bun.write(join(root, "config.toml"), config.replaceAll("<root>", root));
  if (files.repo !== undefined) await Bun.write(join(root, "repo", ".lander.toml"), files.repo);
  return { root, config: loadConfig(join(root, "config.toml")) };
}

/** The message of the ConfigError of the files, with `<root>` for the folder of the files. */
async function loadError(files: { config?: string; repo?: string }): Promise<string> {
  const { root, config } = await load(files);
  const error = await config.then(() => undefined, (reason: unknown) => reason);
  if (!(error instanceof ConfigError)) throw new Error(`expected a ConfigError, got ${String(error)}`);
  return error.message.replace(root, "<root>");
}

const noSkills = { work_skill: undefined, qa_skill: undefined, review_skill: undefined, writing_skill: "lander-writing" };
const noRepoGates = { merge: undefined, promote_prod: undefined, start_project: undefined, post_review: undefined, end_agent: undefined, close_issue: undefined };
/** A `[gates]` table that sets no gate, so each gate has its default. */
const noGates = { each: noRepoGates, tables: new Map() };
const defaultHarnesses = {
  flywheel: { command: "flywheel", ...noSkills },
  claude: { command: "claude", ...noSkills },
  openai: { command: "codex", ...noSkills },
};

const defaultColumns = ["phase", "status", "estimate", "blockers", "pr", "agent", "updated"];

test("reads each key of the config.toml example in docs/configuration.md", async () => {
  const example = docsExample("~/.config/lander/config.toml").replace('"~/repos/data"', '"<root>/repo"');
  const { root, config } = await load({ config: example, repo: "rungs = []\n" });
  expect<unknown>(await config).toEqual({
    agent: { harness: "flywheel", auto_resume: true, branch_prefix: "octocat/" },
    harness: {
      flywheel: {
        command: "flywheel",
        work_skill: "pstack:poteto-mode",
        qa_skill: "qa",
        review_skill: "pr-review",
        writing_skill: "simple-english",
      },
      claude: { command: "claude --model fable --permission-mode auto", ...noSkills },
      openai: defaultHarnesses.openai,
    },
    notifications: { channel: "macos", quiet_time: { from: 22 * 60, to: 7 * 60 } },
    gates: noGates,
    review_queue: {
      enabled: true,
      only_matching: true,
      rules: [
        { match: "title", title: /^hotfix/ },
        { match: "team", team: "crexi/data-eng" },
        { match: "author", author: "octocat" },
        { match: "paths", paths: ["models/**"] },
      ],
    },
    repos: [{ name: "repo", path: join(root, "repo"), github: ["crexi/data"], linear: ["DATA"], rungs: [], ...noRepoGates }],
    board: { columns: ["phase", "status", "blockers", "pr", "agent", "labels"] },
    linear: {
      status_names: new Map([
        ["Waiting for Code Review", "In Review"],
        ["Waiting for QA", "QA"],
      ]),
    },
    theme: "system",
    release_check_minutes: 10,
  });
});

test("starts with the defaults when config.toml does not exist", async () => {
  const root = scratchFolder("lander-config-");
  expect<unknown>(await loadConfig(join(root, "config.toml"))).toEqual({
    agent: { harness: "flywheel", auto_resume: true, branch_prefix: "lander/" },
    harness: defaultHarnesses,
    notifications: { channel: "macos", quiet_time: undefined },
    gates: noGates,
    review_queue: { enabled: true, only_matching: false, rules: [] },
    repos: [],
    board: { columns: defaultColumns },
    linear: { status_names: new Map() },
    theme: "lander",
    release_check_minutes: 5,
  });
});

test("the loader keeps each command as the user wrote it", async () => {
  const written = 'env TERM=xterm  claude --model fable "--append-system-prompt=a  b" ';
  const config = await load({ config: `[harness.claude]\ncommand = '${written}'\n` }).then((loaded) => loaded.config);
  expect<string>(config.harness.claude.command).toBe(written);
});

test("enabled = false turns off the review queue", async () => {
  const config = await load({ config: "[review_queue]\nenabled = false\n" }).then((loaded) => loaded.config);
  expect(config.review_queue.enabled).toBe(false);
});

test("an empty list of columns is a choice, and no list gives the default columns", async () => {
  const columns = async (config: string) => (await (await load({ config })).config).board.columns;
  expect<unknown>(await columns("[board]\ncolumns = []\n")).toEqual([]);
  expect<unknown>(await columns("[board]\n")).toEqual(defaultColumns);
});

test("a skill key with no value gives the built-in behavior, or lander-writing for writing_skill", async () => {
  const config = await load({ config: '[harness.claude]\nwork_skill = ""\nwriting_skill = ""\n' }).then((loaded) => loaded.config);
  expect<unknown>(config.harness.claude).toEqual(defaultHarnesses.claude);
});

test("a Repo path that starts with ~/ is in the home folder", () => {
  const parsed = userFile.parse(Bun.TOML.parse('[[repos]]\npath = "~/repos/data"\n'), { file: "config.toml", key: "" });
  expect<unknown>(parsed.repos).toEqual([{ name: "data", path: join(homedir(), "repos", "data"), github: [], linear: [] }]);
});

test("the Rex session of a Repo has its first GitHub repository as its label, or its name when it has none", () => {
  const toml = '[[repos]]\npath = "~/repos/data"\ngithub = ["crexi/data", "crexi/docs"]\n\n[[repos]]\npath = "~/repos/notes"\n';
  const parsed = userFile.parse(Bun.TOML.parse(toml), { file: "config.toml", key: "" });
  expect(parsed.repos.map(rexSessionOf)).toEqual(["crexi/data", "notes"]);
});

test("loads the Crexi data repo example in docs/configuration.md", async () => {
  const { config } = await load({ repo: docsExample(".lander.toml") });
  const [repo] = (await config).repos;
  expect(repo?.branch_prefix).toBe("feature/");
  expect(repo?.rungs).toEqual([
    {
      name: "dev",
      live: [
        { kind: "branch", branch: "develop" },
        { kind: "workflow", workflow: "deploy.yml", branch: "develop" },
      ],
      promote: { kind: "none" },
      qa: { kind: "skill", skill: undefined },
      status: undefined,
      qa_check: undefined,
    },
    {
      name: "prod",
      live: [
        { kind: "branch", branch: "main" },
        { kind: "workflow", workflow: "deploy.yml", branch: "main" },
      ],
      promote: { kind: "pull_request", from: "develop", to: "main" },
      qa: { kind: "skill", skill: undefined },
      status: undefined,
      qa_check: undefined,
    },
  ]);
});

test("loads the .lander.toml of Lander", async () => {
  const lander = join(import.meta.dir, "..");
  const { config } = await load({ config: `[[repos]]\npath = "${lander}"\n` });
  expect<unknown>((await config).repos).toEqual([{ name: basename(lander), path: lander, github: [], linear: [], rungs: [], ...noRepoGates }]);
});

test.each(["merge", "close_issue"] as const)('%s = "ask" in .lander.toml wins over an auto of config.toml', async (gate) => {
  const { config } = await load({ config: `[gates."crexi/*"]\n${gate} = "auto"\n[[repos]]\npath = "<root>/repo"\n`, repo: `rungs = []\n${gate} = "ask"\n` });
  const { gates, repos: [repo] } = await config;
  expect(repo === undefined ? undefined : gatesOf(gates, "crexi/data", repo)[gate]).toBe("ask");
});

test("the gates example in docs/configuration.md gives the Repos of work more stops than personal Repos", () => {
  const { gates } = userFile.parse(Bun.TOML.parse(docsExample("Work gates and personal gates")), { file: "config.toml", key: "" });
  expect(gatesOf(gates, "octocat/dotfiles", noRepoGates)).toEqual({ merge: "auto", promote_prod: "auto", start_project: "auto", post_review: "ask", end_agent: "auto", close_issue: "auto" });
  expect(gatesOf(gates, "crexi/web", noRepoGates)).toEqual({ merge: "ask", promote_prod: "ask", start_project: "ask", post_review: "ask", end_agent: "ask", close_issue: "ask" });
  expect(gatesOf(gates, "crexi/data", noRepoGates)).toEqual({ merge: "auto", promote_prod: "ask", start_project: "ask", post_review: "ask", end_agent: "ask", close_issue: "ask" });
  expect(gatesOf(gates, "crexi/data", { ...noRepoGates, merge: "ask" }).merge).toBe("ask");
});

/** Loads a Repo with one dev rung, with the given parts and a default for each other part. */
async function devRung(parts: { live?: string; promote?: string; qa?: string }) {
  const live = parts.live ?? '[{ kind = "branch", branch = "develop" }]';
  const promote = parts.promote ?? '{ kind = "none" }';
  const qa = parts.qa === undefined ? "" : `qa = ${parts.qa}\n`;
  const { config } = await load({ repo: `[[rungs]]\nname = "dev"\nlive = ${live}\npromote = ${promote}\n${qa}` });
  return (await config).repos[0]?.rungs[0];
}

test.each([
  ['{ kind = "branch", branch = "develop" }', { kind: "branch", branch: "develop" }],
  ['{ kind = "workflow", workflow = "deploy.yml", branch = "develop" }', { kind: "workflow", workflow: "deploy.yml", branch: "develop" }],
  ['{ kind = "deployment", environment = "production" }', { kind: "deployment", environment: "production" }],
  ['{ kind = "command", command = "./is-live.sh" }', { kind: "command", command: "./is-live.sh" }],
])("reads the live strategy %s", async (strategy, expected) => {
  expect<unknown>((await devRung({ live: `[${strategy}]` }))?.live).toEqual([expected]);
});

test.each([
  ['{ kind = "none" }', { kind: "none" }],
  ['{ kind = "pull_request", from = "develop", to = "main" }', { kind: "pull_request", from: "develop", to: "main" }],
  ['{ kind = "workflow", workflow = "promote.yml" }', { kind: "workflow", workflow: "promote.yml" }],
  ['{ kind = "command", command = "./promote.sh" }', { kind: "command", command: "./promote.sh" }],
])("reads the promote strategy %s", async (strategy, expected) => {
  expect<unknown>((await devRung({ promote: strategy }))?.promote).toEqual(expected);
});

test.each([
  ['{ kind = "skill", skill = "qa" }', { kind: "skill", skill: "qa" }],
  ['{ kind = "command", command = "./qa.sh" }', { kind: "command", command: "./qa.sh" }],
  ['{ kind = "instructions", file = "docs/qa.md" }', { kind: "instructions", file: "docs/qa.md" }],
])("reads the qa strategy %s", async (strategy, expected) => {
  expect<unknown>((await devRung({ qa: strategy }))?.qa).toEqual(expected);
});

test("a rung can give more than one live strategy", async () => {
  const live = '[{ kind = "branch", branch = "develop" }, { kind = "command", command = "./is-live.sh" }]';
  expect((await devRung({ live }))?.live).toEqual([
    { kind: "branch", branch: "develop" },
    { kind: "command", command: "./is-live.sh" },
  ]);
});

const devToml = '[[rungs]]\nname = "dev"\nlive = [{ kind = "branch", branch = "develop" }]\npromote = { kind = "none" }\n';

test("a rung reads its QA check", async () => {
  const { config } = await load({ repo: `${devToml}qa_check = "./scripts/check-dev.sh"\n` });
  expect((await config).repos[0]?.rungs[0]?.qa_check).toBe("./scripts/check-dev.sh");
});

test.each([
  {
    config: '[chat]\nharness = "claude"\n',
    message: '<root>/config.toml: chat must be one of the keys "agent", "harness", "notifications", "gates", "review_queue", "repos", "board", "linear", "theme", "release_check_minutes".',
  },
  {
    config: '[mission]\nharness = "claude"\n', // terminology: keep, the old key that the error names
    message: "<root>/config.toml: mission must be renamed to agent.", // terminology: keep, the old key that the error names
  },
  ...["auto_start_label", "max_auto_agents", "max_auto_missions"].map((key) => ({ // terminology: keep, the old key that the error names
    config: `[agent]\n${key} = 2\n`,
    message: `<root>/config.toml: agent.${key} must be one of the keys "harness", "auto_resume", "branch_prefix".`,
  })),
  {
    config: '[agent]\nharness = "codex"\n',
    message: '<root>/config.toml: agent.harness must be one of "flywheel", "claude", "openai".',
  },
  ...['""', '"  "'].map((blank) => ({
    config: `[agent]\nbranch_prefix = ${blank}\n`,
    message: '<root>/config.toml: agent.branch_prefix must be a branch prefix, for example "lander/" or "gclunies-".',
  })),
  ...['""', '"  "'].map((blank) => ({
    repo: `rungs = []\nbranch_prefix = ${blank}\n`,
    message: '<root>/repo/.lander.toml: branch_prefix must be a branch prefix, for example "lander/" or "gclunies-".',
  })),
  {
    config: '[harness.flywhel]\nwork_skill = "x"\n',
    message: '<root>/config.toml: harness.flywhel must be one of "flywheel", "claude", "openai".',
  },
  {
    config: '[harness.flywheel]\nwork_skil = "x"\n',
    message: '<root>/config.toml: harness.flywheel.work_skil must be one of the keys "command", "work_skill", "qa_skill", "review_skill", "writing_skill".',
  },
  {
    config: '[harness.flywheel]\nplan_skill = "grilling"\n',
    message: '<root>/config.toml: harness.flywheel.plan_skill must be one of the keys "command", "work_skill", "qa_skill", "review_skill", "writing_skill".',
  },
  {
    config: '[harness.claude]\ncommand = " "\n',
    message: '<root>/config.toml: harness.claude.command must be a command that starts the harness, for example "claude --model fable".',
  },
  {
    config: '[review_queue]\nenabled = "yes"\n',
    message: "<root>/config.toml: review_queue.enabled must be true or false.",
  },
  {
    config: '[review_queue]\nrules = [{ title = "^fix", author = "octocat" }]\n',
    message:
      '<root>/config.toml: review_queue.rules[0] must be a table with one of the keys "title", "team", "author", "paths", for example { title = "^fix" }.',
  },
  {
    config: '[review_queue]\nrules = [{ title = "(" }]\n',
    message: '<root>/config.toml: review_queue.rules[0].title must be a regular expression, for example "^fix".',
  },
  {
    config: '[review_queue]\nrules = [{ team = "data-eng" }]\n',
    message: '<root>/config.toml: review_queue.rules[0].team must be a GitHub team as "org/team", for example "crexi/data-eng".',
  },
  {
    config: "[review_queue]\nrules = [{ paths = [] }]\n",
    message: '<root>/config.toml: review_queue.rules[0].paths must be a list of one or more globs, for example paths = ["models/**"].',
  },
  {
    config: '[[repos]]\npath = "repos/data"\n',
    message: '<root>/config.toml: repos[0].path must be an absolute path, or a path that starts with "~/", for example "~/repos/data".',
  },
  {
    config: '[[repos]]\npath = "<root>/repo"\ngithub = ["data"]\n',
    message: '<root>/config.toml: repos[0].github[0] must be a GitHub repository as "owner/name", for example "crexi/data".',
  },
  {
    config: '[[repos]]\npath = "<root>/repo"\nlinear = ["data"]\n',
    message: '<root>/config.toml: repos[0].linear[0] must be the key of a Linear team, for example "DATA".',
  },
  {
    config: '[[repos]]\npath = "<root>/one/repo"\n[[repos]]\npath = "<root>/two/repo"\n',
    message: '<root>/config.toml: repos[1].path must be a folder whose name no other Repo has, because the board shows each Repo by the name of its folder.',
  },
  {
    config: '[[repos]]\npath = "<root>/repo"\ngithub = ["crexi/data"]\n[[repos]]\npath = "<root>/other"\ngithub = ["Crexi/data"]\n',
    message: '<root>/config.toml: repos[1].github[0] must be a GitHub repository that no other Repo names, because each Issue belongs to one Repo.',
  },
  {
    config: '[[repos]]\npath = "<root>/repo"\nlinear = ["DATA"]\n[[repos]]\npath = "<root>/other"\nlinear = ["DATA"]\n',
    message: '<root>/config.toml: repos[1].linear[0] must be a Linear team that no other Repo names, because each Issue belongs to one Repo.',
  },
  {
    config: 'colour = "blue"\n',
    message: '<root>/config.toml: colour must be one of the keys "agent", "harness", "notifications", "gates", "review_queue", "repos", "board", "linear", "theme", "release_check_minutes".',
  },
  {
    config: '[agent]\nauto_resume = "no"\n',
    message: "<root>/config.toml: agent.auto_resume must be true or false.",
  },
  {
    config: '[notifications]\nchannel = "slack"\n',
    message: '<root>/config.toml: notifications.channel must be one of "macos", "none".',
  },
  {
    config: '[notifications]\nquiet_time = "22:00-7:00"\n',
    message: '<root>/config.toml: notifications.quiet_time must be a time range as "HH:MM-HH:MM" on the clock of the Mac, for example "22:00-07:00".',
  },
  {
    config: '[notifications]\nquiet_time = { from = "22:00", to = "07:00" }\n',
    message: '<root>/config.toml: notifications.quiet_time must be a time range as "HH:MM-HH:MM" on the clock of the Mac, for example "22:00-07:00".',
  },
  ...["0", "2.5", '"5"'].map((value) => ({
    config: `release_check_minutes = ${value}\n`,
    message: "<root>/config.toml: release_check_minutes must be a whole number of minutes, 1 or more, for example 5.",
  })),
  ...[
    { columns: '["phase", "priority"]', error: '[1] must be one of "phase", "status", "estimate", "blockers", "pr", "agent", "updated", "assignees", "labels", not "priority".' },
    { columns: '["phase", "status", "phase"]', error: '[2] must be a column that the list does not have yet, not "phase" again.' },
    { columns: '"phase"', error: ' must be a list of columns from "phase", "status", "estimate", "blockers", "pr", "agent", "updated", "assignees", "labels", for example columns = ["phase", "status"].' },
  ].map(({ columns, error }) => ({ config: `[board]\ncolumns = ${columns}\n`, message: `<root>/config.toml: board.columns${error}` })),
  ...['""', '"  "', "3"].map((name) => ({
    config: `[linear.status_names]\n"Waiting for QA" = ${name}\n`,
    message: '<root>/config.toml: linear.status_names."Waiting for QA" must be a short name for the status, for example "In Review".',
  })),
  {
    config: '[linear]\nstatus_names = "QA"\n',
    message: '<root>/config.toml: linear.status_names must be a table with a short name for each Linear status, for example { "Waiting for QA" = "QA" }.',
  },
  {
    config: '[gates]\nmerge = "maybe"\n',
    message: '<root>/config.toml: gates.merge must be one of "ask", "auto".',
  },
  {
    config: '[gates]\nmerj = "ask"\n',
    message:
      '<root>/config.toml: gates.merj must be one of the keys "merge", "promote_prod", "start_project", "post_review", "end_agent", "close_issue", or a table for the Repos of one owner or for one Repo, for example [gates."crexi/*"] or [gates."crexi/data"].',
  },
  {
    config: '[gates."crexi/*"]\nmerge = "yes"\n',
    message: '<root>/config.toml: gates."crexi/*".merge must be one of "ask", "auto".',
  },
  {
    config: '[gates."crexi/*"]\nmerge = "ask"\n[gates."Crexi/*"]\nmerge = "auto"\n',
    message: '<root>/config.toml: gates."Crexi/*" must be a key that no other table of [gates] has, because Lander matches the names of Repos in any case.',
  },
  {
    config: "[agent]\nauto_resume = = true\n",
    message: '<root>/config.toml: the file must be valid TOML, but the TOML parser says "TOML Parse error: Expected a value but found \'=\'".',
  },
  {
    message: "<root>/repo/.lander.toml: rungs must be a list of rungs, for example rungs = [] for a Repo with no deploy target.",
  },
  {
    repo: '[[rungs]]\nname = "qa"\nlive = [{ kind = "branch", branch = "develop" }]\npromote = { kind = "none" }\n',
    message: '<root>/repo/.lander.toml: rungs[0].name must be one of "dev", "staging", "prod".',
  },
  {
    repo: '[[rungs]]\nname = "dev"\nlive = [{ kind = "tag", tag = "v*" }]\npromote = { kind = "none" }\n',
    message: '<root>/repo/.lander.toml: rungs[0].live[0].kind must be one of "branch", "command", "deployment", "workflow".',
  },
  {
    repo: '[[rungs]]\nname = "dev"\nlive = []\npromote = { kind = "none" }\n',
    message:
      '<root>/repo/.lander.toml: rungs[0].live must be a list of one or more live strategies, for example live = [{ kind = "branch", branch = "main" }].',
  },
  {
    repo: '[[rungs]]\nname = "dev"\nlive = [{ kind = "branch", brnch = "develop" }]\npromote = { kind = "none" }\n',
    message: '<root>/repo/.lander.toml: rungs[0].live[0].brnch must be one of the keys "kind", "branch".',
  },
  {
    repo: '[[rungs]]\nname = "dev"\nlive = [{ kind = "branch", branch = "develop" }]\n',
    message: '<root>/repo/.lander.toml: rungs[0].promote must be a table with kind = one of "command", "none", "pull_request", "workflow".',
  },
  {
    repo: '[[rungs]]\nname = "dev"\nlive = [{ kind = "branch", branch = "develop" }]\npromote = { kind = "pull_request", from = "develop" }\n',
    message: '<root>/repo/.lander.toml: rungs[0].promote.to must be a branch name, for example "main".',
  },
  {
    repo: `${devToml}qa = { kind = "manual" }\n`,
    message: '<root>/repo/.lander.toml: rungs[0].qa.kind must be one of "command", "instructions", "skill".',
  },
  {
    repo: devToml.replace('"dev"', '"prod"') + devToml,
    message:
      '<root>/repo/.lander.toml: rungs[1].name must be a name after "prod", because the rungs go in the order "dev", "staging", "prod", each one time.',
  },
  {
    repo: devToml + devToml,
    message:
      '<root>/repo/.lander.toml: rungs[1].name must be a name after "dev", because the rungs go in the order "dev", "staging", "prod", each one time.',
  },
  {
    repo: `${devToml}status = 3\n`,
    message: '<root>/repo/.lander.toml: rungs[0].status must be the name of a status of the Tracker, for example "In QA (staging)".',
  },
  {
    repo: 'rungs = []\nmerge = "auto"\n',
    message: '<root>/repo/.lander.toml: merge must be "ask", because only config.toml can set a gate to "auto".',
  },
  {
    repo: 'rungs = []\npost_review = "auto"\n',
    message: '<root>/repo/.lander.toml: post_review must be "ask", because only config.toml can set a gate to "auto".',
  },
  {
    repo: 'rungs = []\nend_agent = "auto"\n',
    message: '<root>/repo/.lander.toml: end_agent must be "ask", because only config.toml can set a gate to "auto".',
  },
  {
    repo: 'rungs = []\nclose_issue = "auto"\n',
    message: '<root>/repo/.lander.toml: close_issue must be "ask", because only config.toml can set a gate to "auto".',
  },
])("a bad file gives one error: $message", async ({ message, ...files }) => {
  expect(await loadError(files)).toBe(message);
});

type Node = { form: string; fields?: Record<string, Node>; item?: Node; items?: Record<string, Node>; keys?: { options: readonly string[] } };

/** A pattern for each key of the definition: the key in a TOML example, as `key = ` or as a table `[key]`. */
function examples(node: Node, name = ""): RegExp[] {
  return [
    ...Object.entries(node.fields ?? {}).flatMap(([key, inner]) => [new RegExp(`\\b${key}( = |\\])`), ...examples(inner, key)]),
    ...(node.keys?.options ?? []).map((option) => new RegExp(`\\[${name}\\.${option}\\]`)),
    ...(node.item === undefined ? [] : examples(node.item, name)),
    ...Object.values(node.items ?? {}).flatMap((inner) => examples(inner, name)),
  ];
}

test("docs/configuration.md shows each key and each kind with an example", () => {
  const settings: Field<unknown>[] = kinds.map((kind) => kind.settings);
  const patterns = [userFile, repoFile, ...settings].flatMap((definition) => examples(definition));
  const kindPatterns = kinds.map((kind) => new RegExp(`\\{ kind = "${kind.name}"`));
  const missing = [...patterns, ...kindPatterns].filter((pattern) => !pattern.test(docs));
  expect(missing).toEqual([]);
  expect(kinds.length).toBe(11);
});

test("a process that follows the config gets a new Repo and a new rung with no restart, and keeps the config before a text that fails the check", async () => {
  const root = scratchFolder("lander-follow-");
  const file = join(root, "config.toml");
  for (const name of ["data", "web"]) await Bun.write(join(root, name, ".lander.toml"), "rungs = []\n");
  await Bun.write(file, `[[repos]]\npath = "${root}/data"\n`);
  const refused: string[] = [];
  const configNow = await followConfig(file, (error) => refused.push(error.message));
  const first = await configNow();
  expect(first.repos.map(({ name }) => name)).toEqual(["data"]);
  expect(await configNow()).toBe(first);

  await Bun.write(file, `[[repos]]\npath = "${root}/data"\n\n[[repos]]\npath = "${root}/web"\n`);
  const added = await configNow();
  expect(added.repos.map(({ name }) => name)).toEqual(["data", "web"]);

  // Only the .lander.toml of a Repo changes.
  await Bun.write(join(root, "web", ".lander.toml"), '[[rungs]]\nname = "dev"\nlive = [{ kind = "branch", branch = "develop" }]\npromote = { kind = "none" }\n');
  const rung = await configNow();
  expect(rung.repos.map(({ rungs }) => rungs.map(({ name }) => name))).toEqual([[], ["dev"]]);

  await Bun.write(join(root, "web", ".lander.toml"), "");
  expect(await configNow()).toBe(rung);
  await Bun.write(file, '[agent]\nharness = "codex"\n');
  expect(await configNow()).toBe(rung);
  expect(await configNow()).toBe(rung);
  expect(refused).toEqual([`${join(root, "web", ".lander.toml")}: rungs must be a list of rungs, for example rungs = [] for a Repo with no deploy target.`, `${file}: agent.harness must be one of "flywheel", "claude", "openai".`]);
});
