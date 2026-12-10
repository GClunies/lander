import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { ConfigError, type Field } from "../src/core/config/field.ts";
import { kinds } from "../src/core/config/kinds.ts";
import { loadConfig } from "../src/core/config/load.ts";
import { repoFile } from "../src/core/config/repo-file.ts";
import { userFile } from "../src/core/config/user-file.ts";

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
  const root = await mkdtemp(join(tmpdir(), "lander-config-"));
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

const noSkills = { plan_skill: undefined, work_skill: undefined, qa_skill: undefined, review_skill: undefined, writing_skill: undefined };

test("reads each key of the config.toml example in docs/configuration.md", async () => {
  const example = docsExample("~/.config/lander/config.toml").replace('"~/repos/data"', '"<root>/repo"');
  const { root, config } = await load({ config: example, repo: "rungs = []\n" });
  expect(await config).toEqual({
    mission: { harness: "flywheel" },
    chat: { harness: "claude", height_percent: 40 },
    harness: {
      flywheel: {
        plan_skill: "grilling",
        work_skill: "pstack:poteto-mode",
        qa_skill: "qa",
        review_skill: "pr-review",
        writing_skill: "simple-english",
      },
      claude: noSkills,
      openai: noSkills,
    },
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
    repos: [{ name: "repo", path: join(root, "repo"), github: ["crexi/data"], linear: ["DATA"], rungs: [], merge: "github" }],
  });
});

test("starts with the defaults when config.toml does not exist", async () => {
  const root = await mkdtemp(join(tmpdir(), "lander-config-"));
  expect(await loadConfig(join(root, "config.toml"))).toEqual({
    mission: { harness: "flywheel" },
    chat: { harness: "flywheel", height_percent: 30 },
    harness: { flywheel: noSkills, claude: noSkills, openai: noSkills },
    review_queue: { enabled: true, only_matching: false, rules: [] },
    repos: [],
  });
});

test("the chat harness is the mission harness when config.toml names no chat harness", async () => {
  const config = await load({ config: '[mission]\nharness = "openai"\n' }).then((loaded) => loaded.config);
  expect(config.chat.harness).toBe("openai");
});

test("enabled = false turns off the review queue", async () => {
  const config = await load({ config: "[review_queue]\nenabled = false\n" }).then((loaded) => loaded.config);
  expect(config.review_queue.enabled).toBe(false);
});

test("a skill key with no value gives the built-in behavior", async () => {
  const config = await load({ config: '[harness.claude]\nwork_skill = ""\n' }).then((loaded) => loaded.config);
  expect(config.harness.claude).toEqual(noSkills);
});

test("a Repo path that starts with ~/ is in the home folder", () => {
  const parsed = userFile.parse(Bun.TOML.parse('[[repos]]\npath = "~/repos/data"\n'), { file: "config.toml", key: "" });
  expect(parsed.repos).toEqual([{ name: "data", path: join(homedir(), "repos", "data"), github: [], linear: [] }]);
});

test("loads the Crexi data repo example in docs/configuration.md", async () => {
  const { config } = await load({ repo: docsExample(".lander.toml") });
  const [repo] = (await config).repos;
  expect(repo?.merge).toBe("github");
  expect(repo?.rungs).toEqual([
    {
      name: "dev",
      live: [
        { kind: "branch", branch: "develop" },
        { kind: "workflow", workflow: "deploy.yml", branch: "develop" },
      ],
      promote: { kind: "none" },
      qa: { kind: "skill", skill: undefined },
    },
    {
      name: "prod",
      live: [
        { kind: "branch", branch: "main" },
        { kind: "workflow", workflow: "deploy.yml", branch: "main" },
      ],
      promote: { kind: "pull_request", from: "develop", to: "main" },
      qa: { kind: "skill", skill: undefined },
    },
  ]);
});

test("loads the .lander.toml of Lander", async () => {
  const lander = join(import.meta.dir, "..");
  const { config } = await load({ config: `[[repos]]\npath = "${lander}"\n` });
  expect((await config).repos).toEqual([{ name: basename(lander), path: lander, github: [], linear: [], rungs: [], merge: "github" }]);
});

test("merge = \"ask\" makes the merge wait for the user", async () => {
  const { config } = await load({ repo: 'rungs = []\nmerge = "ask"\n' });
  expect((await config).repos[0]?.merge).toBe("ask");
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

test.each([
  {
    config: "[chat]\nheight_percent = 120\n",
    message: "<root>/config.toml: chat.height_percent must be an integer from 10 to 90.",
  },
  {
    config: '[mission]\nharness = "codex"\n',
    message: '<root>/config.toml: mission.harness must be one of "flywheel", "claude", "openai".',
  },
  {
    config: '[harness.flywhel]\nwork_skill = "x"\n',
    message: '<root>/config.toml: harness.flywhel must be one of "flywheel", "claude", "openai".',
  },
  {
    config: '[harness.flywheel]\nwork_skil = "x"\n',
    message:
      '<root>/config.toml: harness.flywheel.work_skil must be one of the keys "plan_skill", "work_skill", "qa_skill", "review_skill", "writing_skill".',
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
    message: '<root>/config.toml: colour must be one of the keys "mission", "chat", "harness", "review_queue", "repos".',
  },
  {
    config: "[chat]\nheight_percent = = 30\n",
    message: '<root>/config.toml: line 2 must be valid TOML, but the TOML parser says "Unexpected =".',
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
    repo: 'rungs = []\nmerge = "auto"\n',
    message: '<root>/repo/.lander.toml: merge must be one of "github", "ask".',
  },
])("a bad file gives one error: $message", async ({ message, ...files }) => {
  expect(await loadError(files)).toBe(message);
});

type Node = { form: string; fields?: Record<string, Node>; item?: Node; keys?: { options: readonly string[] } };

/** A pattern for each key of the definition: the key in a TOML example, as `key = ` or as a table `[key]`. */
function examples(node: Node, name = ""): RegExp[] {
  return [
    ...Object.entries(node.fields ?? {}).flatMap(([key, inner]) => [new RegExp(`\\b${key}( = |\\])`), ...examples(inner, key)]),
    ...(node.keys?.options ?? []).map((option) => new RegExp(`\\[${name}\\.${option}\\]`)),
    ...(node.item === undefined ? [] : examples(node.item, name)),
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
