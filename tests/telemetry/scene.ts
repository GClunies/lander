import type { Database } from "bun:sqlite";
import { spyOn } from "bun:test";
import { join } from "node:path";
import { metricsCommand } from "../../src/cli/metrics.ts";
import { checkConfig, type Config } from "../../src/core/config/load.ts";
import { openDatabase } from "../../src/core/database.ts";
import type { HarnessAdapter, Launch, Agent, RexBlockId } from "../../src/harness/contract.ts";
import type { AgentRow } from "../../src/core/agent.ts";
import type { Launched } from "../../src/telemetry/launch/launch.ts";
import type { TelemetryWatch } from "../../src/telemetry/process/background.ts";
import type { ReviewStart } from "../../src/telemetry/review/agent.ts";
import { type Control, agentOf, prepareAgent, type Target } from "../../src/telemetry/agent.ts";
import { fakeHarness } from "../harness/fake.ts";
import { fakeGitHub } from "./fake-github.ts";
import { scratchFolder } from "../scratch.ts";

type StartRequest = Parameters<HarnessAdapter["start"]>[0];

/** Git with an author, so a test commits with no config of the Mac. */
export const gitAuthor = ["-c", "user.name=lander", "-c", "user.email=lander@example.invalid", "-c", "commit.gpgsign=false"];

/**
 * Makes the Git repo at `path` with one commit on `main`, and its remote `origin`, a bare repo at `<path>.origin.git`, with that commit,
 * and `origin/HEAD` at `origin/main`, as a clone of GitHub has. The folder at `path` can exist already, with its files. Gives the path
 * of the remote. The commit comes from `git fast-import`, and `git remote add -f -m` fetches it and sets `origin/HEAD`, so the setup
 * runs four programs of git: each one costs time in each test that starts an agent.
 */
export async function repoWithOrigin(path: string): Promise<string> {
  const origin = `${path}.origin.git`;
  await Bun.$`git init -q -b main ${path}`;
  const commit = "commit refs/heads/main\ncommitter lander <lander@example.invalid> 1767225600 +0000\ndata 4\ninit\n";
  await Bun.$`git -C ${path} fast-import --quiet < ${new Response(commit)}`;
  await Bun.$`git clone -q --bare ${path} ${origin}`;
  await Bun.$`git -C ${path} remote add -f -m main origin ${origin}`.quiet();
  return origin;
}

/**
 * Adds one commit to `main` of the remote, as a merge on GitHub does, with no change to the repo of the test. The commit writes each
 * file of `files`, by its path, with its text. Gives the hash of the commit.
 */
export async function commitOnOrigin(origin: string, message: string, files: Readonly<Record<string, string>> = {}): Promise<string> {
  const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;
  const writes = Object.entries(files).map(([path, text]) => `M 100644 inline ${path}\n${data(text)}`);
  const commit = `commit refs/heads/main\ncommitter lander <lander@example.invalid> 1767225600 +0000\n${data(message)}from refs/heads/main^0\n${writes.join("")}`;
  await Bun.$`git -C ${origin} fast-import --quiet < ${new Response(commit)}`;
  return (await Bun.$`git -C ${origin} rev-parse main`.text()).trim();
}

/** A watch of telemetry that gives no state, so the board shows no line of telemetry and starts no process. */
export const noTelemetry: TelemetryWatch = () => () => undefined;

/** The stop signal of a poll of the rungs that no stop ends. */
export const noStop = new AbortController().signal;

/**
 * A home folder with the Git repo `repos/data` of `repoWithOrigin`, whose remote is at `origin`, and its `.lander.toml`, a config with
 * that Repo, its GitHub repositories, and the TOML of the test, and a database with the Repo and the Issue #14. The harness of each
 * agent is the fake, `starts` holds each request that it got, `resumes` holds the launch of each resume, and `openTabs` gives each tab
 * of a start that `closeTab` of the control did not close. GitHub answers 404 to each request.
 */
export async function scene(toml = "", landerToml = "rungs = []\n", github: readonly string[] = []) {
  const home = scratchFolder("lander-home-");
  const repo = join(home, "repos", "data");
  const origin = await repoWithOrigin(repo);
  await Bun.write(join(repo, ".lander.toml"), landerToml);
  // The Repo ignores its .lander.toml, so its checkout has no change, and a start fast-forwards its main.
  await Bun.write(join(repo, ".git", "info", "exclude"), ".lander.toml\n");
  const configFile = join(home, ".config", "lander", "config.toml");
  const configText = `${toml}\n[[repos]]\npath = "${repo}"\ngithub = ${JSON.stringify(github)}\n`;
  await Bun.write(configFile, configText);
  const config = await checkConfig(configFile, configText);
  const db = openDatabase(":memory:");
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (1, 1, 'github', 'acme/data', 'i14', '#14', 'One agent for one Issue', '## Acceptance criteria\n\n- [ ] A start writes one agent row.', 'https://github.com/acme/data/issues/14', 'open');
  `);
  const fake = fakeHarness();
  const starts: StartRequest[] = [];
  const resumes: Launch[] = [];
  const tabs = new Set<RexBlockId>();
  const adapter: HarnessAdapter = {
    ...fake,
    start: async (request) => {
      starts.push(request);
      const started = await fake.start(request);
      tabs.add(started.tab.block);
      return started;
    },
    resume: (session, launch) => {
      resumes.push(launch);
      return fake.resume(session, launch);
    },
  };
  const closeTab = async (block: RexBlockId) => void tabs.delete(block);
  const control: Control = { db, config, home, adapterFor: () => adapter, faultsOf: async () => [], github: fakeGitHub(() => undefined).github, now: () => 1_000, closeTab };
  const openTabs = () => [...tabs];
  return { home, configFile, repo, origin, db, fake, starts, resumes, openTabs, control };
}

/** The Project Billing of the Repo data: #21 and #22, and #23, which #21 blocks when `links` is true. The scene also has #14, with no Project. */
export async function billing(toml = "", links = true) {
  const world = await scene(toml);
  world.db.exec(`
    INSERT INTO project (id, tracker, source_id, title, url) VALUES (1, 'github', 'p1', 'Billing', 'https://github.com/orgs/acme/projects/1');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (21, 1, 'github', 'acme/data', 'i21', '#21', 'Invoice table', 'Add the invoice table.', 'https://github.com/acme/data/issues/21', 'open'),
      (22, 1, 'github', 'acme/data', 'i22', '#22', 'Invoice export', 'Export the invoices.', 'https://github.com/acme/data/issues/22', 'open'),
      (23, 1, 'github', 'acme/data', 'i23', '#23', 'Invoice email', 'Mail each invoice.', 'https://github.com/acme/data/issues/23', 'open');
    INSERT INTO issue_project (issue_id, project_id, position) VALUES (21, 1, 0), (22, 1, 0), (23, 1, 0);
  `);
  if (links) world.db.run("INSERT INTO blocked_by (issue_id, blocker_id) VALUES (23, 21)");
  return world;
}

/** The worktrees that Git has for the repo, other than the repo itself, and its branches of Lander, `lander/<name>`. */
export async function madeIn(repo: string): Promise<{ worktrees: number; branches: string[] }> {
  const format = "%(refname:short)";
  const worktrees = (await Bun.$`git -C ${repo} worktree list --porcelain`.text()).split("\n").filter((line) => line.startsWith("worktree "));
  const branches = (await Bun.$`git -C ${repo} for-each-ref --format=${format} refs/heads/lander`.text()).split("\n").filter((line) => line !== "");
  return { worktrees: worktrees.length - 1, branches };
}

/**
 * The control with checks of `lander doctor` that wait until `release`, so a start holds its claim while the test runs another start,
 * and the count of the checks that began.
 */
export function held(control: Control) {
  const doctor = Promise.withResolvers<void>();
  let checks = 0;
  const faultsOf = async () => {
    checks += 1;
    await doctor.promise;
    return [];
  };
  return { control: { ...control, faultsOf }, checks: () => checks, release: () => doctor.resolve() };
}

/**
 * The control with a harness whose session stays pending after its tab opens, as with a real harness, and rejects when `closeTab` of
 * the control closes the tab.
 */
export function pendingSessions(control: Control): Control {
  const closes = new Map<RexBlockId, () => void>();
  return {
    ...control,
    adapterFor: (harness) => {
      const adapter = control.adapterFor(harness);
      return {
        ...adapter,
        start: async (request) => {
          const { tab } = await adapter.start(request);
          const closed = Promise.withResolvers<never>();
          closes.set(tab.block, () => closed.reject(new Error(`The fake tab ${tab.block} closed before its session.`)));
          return { tab, session: closed.promise };
        },
      };
    },
    closeTab: async (block) => {
      await control.closeTab(block);
      closes.get(block)?.();
    },
  };
}

/** The ID and the `Agent` of a start, when its harness gave the session. */
export async function settled(started: Promise<Launched>): Promise<{ id: number; agent: Agent }> {
  const { id, tab, session } = await started;
  return { id, agent: { ...tab, session: await session } };
}

/** The launch of a review that started an agent. A PR that has a review agent already throws. */
export async function reviewLaunched(start: Promise<ReviewStart>): Promise<Launched> {
  const done = await start;
  if (done.kind !== "started") throw new Error(`The PR has the review agent ${done.row.id} already.`);
  return done.launched;
}

/** The `Agent` of a row whose harness gave the session. */
export function withSession(row: AgentRow): Agent {
  const agent = agentOf(row);
  if (!("session" in agent)) throw new Error(`Agent ${row.id} has no session.`);
  return agent;
}

/** Starts an agent for the target with no question, as after a yes of the user, and waits for its session. */
export async function startAgent(control: Control, target: Target) {
  return settled((await prepareAgent(control, target)).start());
}

/** The control with a harness whose `subagents` state that it has subagents with a worktree each. */
export function withSubagents(control: Control): Control {
  return {
    ...control,
    adapterFor: (harness) => {
      const adapter: HarnessAdapter = control.adapterFor(harness);
      return { ...adapter, subagents: () => ({ subagents: true, worktrees: "per_subagent" }) };
    },
  };
}

/** The local days around the start of the epoch, where the clock of a test of telemetry runs, as the range of `lander metrics`. */
export const epochDays = ["--from", "1969-12-31", "--to", "1970-01-01"];

/** What `lander metrics` prints for the arguments at the time, and its exit code. */
export function metricsOf(world: { readonly db: Database; readonly control: { readonly config: Pick<Config, "repos" | "review_queue"> } }, args: string[], now: number) {
  const log = spyOn(console, "log").mockImplementation(() => undefined);
  const error = spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const code = metricsCommand(() => world.db, world.control.config, args, now);
    return { code, out: log.mock.calls.map((call) => String(call[0])).join("\n"), err: error.mock.calls.map((call) => String(call[0])).join("\n") };
  } finally {
    log.mockRestore();
    error.mockRestore();
  }
}

/** The row of the section whose title starts with the text, for the harness and the Repo, with its cells split on runs of spaces. */
export function row(out: string, section: string, harness: string, repo: string): string[] {
  const lines = out.split("\n\n").find((block) => block.startsWith(section))?.split("\n") ?? [];
  return (lines.find((line) => line.startsWith(`${harness} `) && line.split(/ {2,}/)[1] === repo) ?? "").split(/ {2,}/);
}
