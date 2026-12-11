import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { sharedSkills } from "../../src/core/config/skills.ts";
import type { AbsolutePath, SkillName } from "../../src/core/config/user-file.ts";
import { setupFor } from "../../src/harness/adapters.ts";
import { lines } from "../../src/harness/lines.ts";
import { type HarnessSetup, reachOf } from "../../src/harness/setup.ts";

// The shared skill folders that each adapter declares, against the installed harness: a made-up skill in .agents/skills of a new Repo,
// and one in ~/.agents/skills. Run `bun run test:skills`. `bun run test` and CI do not run it. No test changes a folder of a harness
// in the home folder: a test that needs the skills of the user reads ~/.agents/skills and changes nothing.

/** A new Git repo with a made-up skill in .agents/skills, and a new home folder with another made-up skill in ~/.agents/skills. */
async function folders() {
  const root = await mkdtemp(join(tmpdir(), "lander-skills-"));
  const repo = join(root, "repo") as AbsolutePath;
  const home = join(root, "home");
  const id = root.slice(-6).toLowerCase().replace(/[^a-z0-9]/g, "x");
  const names = { repo: `lander-probe-repo-${id}` as SkillName, home: `lander-probe-home-${id}` as SkillName };
  await Bun.$`git init -q ${repo}`;
  await Bun.$`git -C ${repo} -c user.name=lander -c user.email=lander@example.invalid commit -q --allow-empty -m init`;
  const skill = (folder: string, name: string) =>
    Bun.write(join(folder, ".agents", "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: A made-up skill of a test of Lander.\n---\n\nReply with OK.\n`);
  await skill(repo, names.repo);
  await skill(home, names.home);
  return { repo, home, names };
}

/** Whether the harness of the setup data reads each shared skill folder by itself, with no folder of its own between. */
function reads(setup: HarnessSetup, repo: AbsolutePath): { home: boolean; repo: boolean } {
  const name = "any" as SkillName;
  return {
    home: reachOf(setup, { name, folder: "home" }).kind === "reads",
    repo: reachOf(setup, { name, folder: "repo", repo: { name: "repo", path: repo } }).kind === "reads",
  };
}

/** Runs the repair command of the adapter for a skill of the Repo, as the user runs it. */
async function repair(harness: "claude" | "flywheel", name: SkillName, repo: AbsolutePath): Promise<void> {
  const reach = reachOf(setupFor(harness), { name, folder: "repo", repo: { name: "repo", path: repo } });
  if (reach.kind !== "missing") throw new Error(`${harness} reads .agents/skills of a Repo.`);
  await Bun.$`sh -c ${reach.repair}`.quiet();
}

/** The skills that Claude lists in the first event of `claude -p`, with a home folder of the test. Claude reads its configuration from CLAUDE_CONFIG_DIR. */
async function claudeSkills(folder: string, home: string): Promise<string[]> {
  const env = { ...Bun.env, HOME: home, CLAUDE_CONFIG_DIR: Bun.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude") };
  const run = Bun.spawn(["claude", "-p", "--model", "haiku", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "Reply with OK."], { cwd: folder, env, stdout: "pipe", stderr: "ignore" });
  try {
    for await (const line of lines(run.stdout)) {
      const event: { type?: string; subtype?: string; skills?: string[] } = JSON.parse(line);
      if (event.type === "system" && event.subtype === "init") return event.skills ?? [];
    }
    throw new Error("Claude printed no init event.");
  } finally {
    run.kill();
  }
}

test("Claude reads no shared skill folder by itself, and the repair command of a Repo makes the skill a skill of Claude", async () => {
  const { repo, home, names } = await folders();
  const seen = await claudeSkills(repo, home);
  expect({ home: seen.includes(names.home), repo: seen.includes(names.repo) }).toEqual(reads(setupFor("claude"), repo));
  await repair("claude", names.repo, repo);
  expect(await claudeSkills(repo, home)).toContain(names.repo);
}, 120_000);

/** The skills that `skills/list` of `codex app-server` gives for the folder, with a home folder of the test. */
async function codexSkills(folder: string, home: string): Promise<string[]> {
  const server = Bun.spawn(["codex", "app-server"], { cwd: folder, env: { ...Bun.env, HOME: home }, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  const replies = lines(server.stdout);
  const send = (message: object) => {
    server.stdin.write(`${JSON.stringify(message)}\n`);
    server.stdin.flush();
  };
  const reply = async (id: number) => {
    for (let line = await replies.next(); line.done !== true; line = await replies.next()) {
      const message: { id?: number; result?: { data?: { skills?: { name: string }[] }[] } } = JSON.parse(line.value);
      if (message.id === id) return message.result;
    }
    throw new Error("codex app-server exited.");
  };
  try {
    send({ id: 0, method: "initialize", params: { clientInfo: { name: "lander", title: "Lander", version: "0.0.0" }, capabilities: null } });
    await reply(0);
    send({ method: "initialized" });
    send({ id: 1, method: "skills/list", params: { cwds: [folder], forceReload: true } });
    return ((await reply(1))?.data ?? []).flatMap(({ skills = [] }) => skills.map(({ name }) => name));
  } finally {
    server.kill();
  }
}

test("Codex reads both shared skill folders", async () => {
  const { repo, home, names } = await folders();
  const seen = await codexSkills(repo, home);
  expect({ home: seen.includes(names.home), repo: seen.includes(names.repo) }).toEqual(reads(setupFor("openai"), repo));
}, 60_000);

/**
 * Whether the Flywheel chat of a new ACP session in the folder loads the skill with its skill tool. The chat has no other tool, so it cannot
 * read the file of the skill. The answer is the `skill.loaded` fact of the folder. Flywheel needs the home folder of the user for its sign-in.
 */
async function flywheelLoads(folder: string, skill: string): Promise<boolean> {
  const off = ["list", "read", "search", "bash", "code", "web", "recall", "write", "edit"].flatMap((tool) => ["--disable-tool", tool]);
  const agent = Bun.spawn(["flywheel", "--headless", ...off], { cwd: folder, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  const replies = lines(agent.stdout);
  let next = 0;
  const request = async (method: string, params: object): Promise<{ sessionId?: string }> => {
    const id = next++;
    agent.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    agent.stdin.flush();
    for (let line = await replies.next(); line.done !== true; line = await replies.next()) {
      const message: { id?: number; method?: string; result?: { sessionId?: string } } = JSON.parse(line.value);
      if (message.id === id && message.method === undefined) return message.result ?? {};
    }
    throw new Error("flywheel --headless exited.");
  };
  try {
    await request("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
    const { sessionId } = await request("session/new", { cwd: folder, mcpServers: [] });
    const prompt = `Call your skill tool one time, with action load and skill_id ${skill}. Use no other tool. Then reply with one word: loaded or missing.`;
    await request("session/prompt", { sessionId, prompt: [{ type: "text", text: prompt }] });
  } finally {
    agent.kill();
  }
  const facts = await Bun.$`flywheel events search skill.loaded`.cwd(folder).nothrow().text();
  return facts.includes(`{"name":"${skill}"}`);
}

test("Flywheel reads ~/.agents/skills and not .agents/skills of a Repo, and the repair command makes the skill of the Repo a skill of Flywheel", async () => {
  const { repo, names } = await folders();
  // Flywheel gives its agent no skill that only a person can start, so the test uses a skill with no `disable-model-invocation: true`.
  const skills = await sharedSkills(homedir(), []);
  const texts = await Promise.all(skills.map(({ name }) => Bun.file(join(homedir(), ".agents", "skills", name, "SKILL.md")).text()));
  const own = skills.find((_, at) => !/^disable-model-invocation: true$/m.test(texts[at] ?? ""));
  if (own === undefined) throw new Error("The test needs one skill in ~/.agents/skills that the agent can start.");
  expect({ home: await flywheelLoads(repo, own.name), repo: await flywheelLoads(repo, names.repo) }).toEqual(reads(setupFor("flywheel"), repo));
  await repair("flywheel", names.repo, repo);
  expect(await flywheelLoads(repo, names.repo)).toBe(true);
}, 600_000);
