import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { openDatabase, userDatabaseFile } from "../../src/core/database.ts";
import { scratchFolder } from "../scratch.ts";

/** The rex of the Rex app in a home folder, where Rex installs it on macOS. */
export const appRex = (folder: string) => join(folder, "Library", "Application Support", "com.superlogical.rex", "RexServer", "Versions", "Current", "Rex Server.app", "Contents", "MacOS", "rex");

/**
 * A scratch home folder that the test removes at its end. The fake rex of `fakeRex` is in its Rex app folder, so telemetry finds rex
 * also where no rex is on the PATH, as on a Mac with Rex.
 */
export function home(): string {
  const folder = scratchFolder("lander-home-");
  fakeRex(appRex(folder));
  return folder;
}

export const dataOf = (folder: string) => join(folder, ".local", "share", "lander");
export const logOf = (folder: string) => join(dataOf(folder), "telemetry.log");
/** The first line of the header on a screen of 80 columns, with the status of telemetry at its right, with no spaces at its end. */
export const headerOf = (status: string) => {
  const right = `${status}  read now`;
  return ` ◆ Lander${" ".repeat(79 - " ◆ Lander".length - right.length)}${right}`;
};

/** Waits until `check` gives a value, and gives the value. */
export async function until<T>(check: () => T | undefined, what: string): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (let value = check(); ; value = check()) {
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await Bun.sleep(50);
  }
}

export const flywheel = join(import.meta.dir, "..", "harness", "flywheel");
/** The message of #14, with the repeat mark only when the first delivery stopped. */
const message = (mark: string) => [
  "[Lander] Automatic message, not from the user.",
  "",
  `Signal 1 from GitHub, for #14: check \`test\` failed on PR 12 at h12.${mark}`,
  "Do: Find out why it failed, and get it to pass.",
  "Link: https://github.com/acme/data/pull/12",
].join("\n");
export const signalLine = message("");
export const markedLine = message(" (can be a repeat: telemetry stopped during its delivery)");
/** The delivery row of the signal of #14 while its send runs, and after the harness has the fact. */
export const sending = [{ signal_id: 1, agent_id: 1, finished: 0 }];
export const delivered = [{ signal_id: 1, agent_id: 1, finished: 1 }];

/**
 * Writes a fake rex at `file`, whose tabs run until the process that asks exits and whose OSC 7501 root record of each tab is idle. With
 * `calls`, it adds the arguments of each call to that file as one line.
 */
export function fakeRex(file: string, calls?: string) {
  mkdirSync(dirname(file), { recursive: true });
  const rex = [
    "#!/bin/sh",
    ...(calls === undefined ? [] : [`echo "$*" >> '${calls}'`]),
    'case "$1 $5" in',
    `  "--autostart=false ") [ "$4" = session.list ] || exit 1; echo '{"sessions":[]}' ;;`,
    `  "api com.superlogical.terminal.process") echo '{"child":{"pid":1}}' ;;`,
    `  "api com.superlogical.terminal.program_status") echo '{"records":[{"state":"idle","updated_at":"2026-12-11T00:00:00Z"}]}' ;;`,
    '  "wait "*) while kill -0 "$PPID" 2>/dev/null; do sleep 0.1; done ;;',
    `  "events "*) echo '{"connected":true}'; while kill -0 "$PPID" 2>/dev/null; do sleep 0.1; done ;;`,
    "  *) exit 1 ;;",
    "esac",
    "",
  ];
  writeFileSync(file, rex.join("\n"));
  chmodSync(file, 0o755);
}

/**
 * A home folder with the Repo `data`, and a Flywheel agent for #14 with one signal that the agent did not get. `variables` give a
 * PATH with the fake rex of `fakeRex` in the folder `bin` of the home folder, and the recorded Flywheel. Its ACP agent writes each prompt
 * to a file, and it holds its answer until `release`, so the delivery of the signal runs until then.
 */
export async function agentHome() {
  const folder = home();
  const repo = join(folder, "data");
  await Bun.$`git init -q ${repo}`;
  writeFileSync(join(repo, ".lander.toml"), "rungs = []\n");
  mkdirSync(join(folder, ".config", "lander"), { recursive: true });
  writeFileSync(join(folder, ".config", "lander", "config.toml"), `[agent]\nharness = "flywheel"\n\n[[repos]]\npath = "${repo}"\n`);
  const bin = join(folder, "bin");
  fakeRex(join(bin, "rex"));
  mkdirSync(dataOf(folder), { recursive: true });
  const db = openDatabase(userDatabaseFile(folder));
  // #14 is closed: the Repo names no GitHub repository, so telemetry would close an open #14 and deliver that signal too. Its agent has
  // the PR 12, which closed with no merge, so the agent runs after the close and gets no fact of a mergeable PR.
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (1, 1, 'github', 'acme/data', 'i14', '#14', 'One agent for one Issue', '', 'https://github.com/acme/data/issues/14', 'closed');
    INSERT INTO agent (id, repo_id, harness, session, block, folder, started_at) VALUES (1, 1, 'flywheel', '04f6829ec2fe', 'block-14', '${repo}', 1000);
    INSERT INTO work (agent_id, issue_id) VALUES (1, 1);
    INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES ('acme/data', 12, 'change', 1, 1500, 'h12', 1500, 'closed');
    INSERT INTO signal (source_id, step, observed_at, pull_request_id, origin, fact, action, head_sha, url)
      VALUES ('check', 'ci', 2000, 1, 'GitHub', 'check \`test\` failed on PR 12 at h12', 'Find out why it failed, and get it to pass', 'h12', 'https://github.com/acme/data/pull/12');
  `);
  db.close();
  const prompts = join(folder, "prompts");
  const release = join(folder, "release");
  const variables = {
    PATH: `${bin}:${join(flywheel, "bin")}:${process.env.PATH}`,
    LANDER_ACP_TRANSCRIPT: join(flywheel, "fixtures", "acp-prompt.jsonl"),
    LANDER_ACP_PROMPTS: prompts,
    LANDER_ACP_HOLD: release,
  };
  const deliveries = () => {
    const read = openDatabase(userDatabaseFile(folder));
    try {
      return read.query("SELECT signal_id, agent_id, finished FROM delivery").all();
    } finally {
      read.close();
    }
  };
  return {
    folder,
    variables,
    /** The prompt of each delivery that reached Flywheel, in order. */
    prompts: (): string[] => (existsSync(prompts) ? readFileSync(prompts, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []),
    release: () => writeFileSync(release, ""),
    deliveries,
  };
}
