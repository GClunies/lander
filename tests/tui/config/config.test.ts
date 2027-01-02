import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { buildBinary, copyOfSources } from "../screen.ts";
import { scratchFolder } from "../../scratch.ts";

const repo = join(import.meta.dir, "..", "..", "..");
const lander = join(repo, "dist", "lander");

/** A home folder with `config.toml`, and one Repo with the given `.lander.toml`. */
async function home(files: { config: string; repo?: string }): Promise<string> {
  const folder = scratchFolder("lander-home-");
  await Bun.write(join(folder, ".config", "lander", "config.toml"), files.config.replaceAll("<home>", folder));
  if (files.repo !== undefined) await Bun.write(join(folder, "repo", ".lander.toml"), files.repo);
  return folder;
}

function run(binary: string, homeFolder: string) {
  const result = Bun.spawnSync([binary], { env: { ...process.env, HOME: homeFolder } });
  return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString().replaceAll(homeFolder, "<home>") };
}

const oneRepo = '[[repos]]\npath = "<home>/repo"\n';

test.each([
  { config: "[chat]\nheight_percent = 40\n", error: 'chat must be one of the keys "agent", "harness", "notifications", "gates", "review_queue", "repos", "board", "linear", "theme", "release_check_minutes".' },
  { config: '[agent]\nauto_start_label = "lander"\n', error: 'agent.auto_start_label must be one of the keys "harness", "auto_resume", "branch_prefix".' },
])("lander does not start with a bad config.toml, and it starts no telemetry: $error", async ({ config, error }) => {
  const folder = await home({ config });
  expect(run(lander, folder)).toEqual({ exitCode: 1, stdout: "", stderr: `<home>/.config/lander/config.toml: ${error}\n` });
  const status = Bun.spawnSync([lander, "telemetry", "status"], { env: { ...process.env, HOME: folder } });
  expect(status.exitCode).toBe(1);
  expect(existsSync(join(folder, ".local", "share", "lander", "telemetry.log"))).toBe(false);
}, { timeout: 20_000 });

test("the binary reads each kind of each part", async () => {
  const rungs = [
    '[[rungs]]\nname = "dev"',
    'live = [{ kind = "branch", branch = "develop" }, { kind = "deployment", environment = "dev" }]',
    'promote = { kind = "none" }',
    'qa = { kind = "command", command = "./qa.sh" }',
    '[[rungs]]\nname = "staging"',
    'live = [{ kind = "workflow", workflow = "deploy.yml", branch = "staging" }, { kind = "command", command = "./is-live.sh" }]',
    'promote = { kind = "workflow", workflow = "promote.yml" }',
    'qa = { kind = "instructions", file = "docs/qa.md" }',
    '[[rungs]]\nname = "prod"',
    'live = [{ kind = "branch", branch = "main" }]',
    'promote = { kind = "pull_request", from = "staging", to = "main" }',
    'qa = { kind = "skill", skill = "qa" }',
  ];
  const folder = await home({ config: `${oneRepo}[[repos]]\npath = "<home>/second"\n`, repo: `${rungs.join("\n")}\n` });
  // The second Repo uses the last kind. Each kind parses, so the one error is the bad merge gate of the second Repo.
  await Bun.write(join(folder, "second", ".lander.toml"), 'merge = "maybe"\n[[rungs]]\nname = "prod"\nlive = [{ kind = "branch", branch = "main" }]\npromote = { kind = "command", command = "./promote.sh" }\n');
  expect(run(lander, folder).stderr).toBe('<home>/second/.lander.toml: merge must be "ask", because only config.toml can set a gate to "auto".\n');
}, { timeout: 20_000 });

const tagKind = `import { text } from "../../field.ts";
import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface LiveKinds {
    tag: { tag: string };
  }
}

export default defineKind("live", "tag", { tag: text('a tag name, for example "prod"') }, { holds: ({ tag }, commit, facts) => facts.contains(tag, commit) });
`;

test(
  "a new kind is one new module, with no other change",
  async () => {
    const copy = await copyOfSources();
    await Bun.write(join(copy, "src", "core", "config", "kinds", "live", "tag.ts"), tagKind);

    await Bun.$`${join(repo, "node_modules", ".bin", "tsc")} --noEmit`.cwd(copy);
    const { errors, binary } = await buildBinary(copy);
    expect(errors).toBe("");

    const folder = await home({ config: oneRepo, repo: '[[rungs]]\nname = "dev"\nlive = [{ kind = "tag" }]\npromote = { kind = "none" }\n' });
    expect(run(binary, folder).stderr).toBe(
      '<home>/repo/.lander.toml: rungs[0].live[0].tag must be a tag name, for example "prod".\n',
    );
    expect(run(lander, folder).stderr).toBe(
      '<home>/repo/.lander.toml: rungs[0].live[0].kind must be one of "branch", "command", "deployment", "workflow".\n',
    );
  },
  { timeout: 60_000 },
);
