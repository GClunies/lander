import { expect, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openUserDatabase } from "../../../src/core/database.ts";
import { scratchFolder } from "../../scratch.ts";
import { rexAppHere } from "../../harness/rex-app.ts";

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

const src = join(import.meta.dir, "..", "..", "..", "src");

/**
 * A home folder with the Repo `data` of the GitHub repository acme/data, and an agent for #14 with one signal that it did not get.
 */
async function agentHome() {
  const home = scratchFolder("lander-home-");
  const repo = join(home, "data");
  await Bun.$`git init -q ${repo}`;
  await Bun.$`git -C ${repo} -c user.name=lander -c user.email=lander@example.invalid commit -q --allow-empty -m init`;
  writeFileSync(join(repo, ".lander.toml"), "rungs = []\n");
  await Bun.write(
    join(home, ".config", "lander", "config.toml"),
    `[agent]\nharness = "flywheel"\n\n[[repos]]\npath = "${repo}"\ngithub = ["acme/data"]\n`,
  );
  const db = openUserDatabase(home);
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (1, 1, 'github', 'acme/data', 'i14', '#14', 'One agent for one Issue', '', 'https://github.com/acme/data/issues/14', 'open');
    INSERT INTO agent (id, repo_id, harness, session, block, folder, started_at) VALUES (1, 1, 'flywheel', 's14', 'block-14', '${repo}', 1000);
    INSERT INTO work (agent_id, issue_id) VALUES (1, 1);
    INSERT INTO signal (source_id, step, observed_at, issue_id, origin, fact, action, url) VALUES ('check', 'ci', 2000, 1, 'GitHub', 'check \`test\` failed on PR 12', 'Get it to pass', 'https://github.com/acme/data/pull/12');
  `);
  return { home, db };
}

/** A folder with a fake rex that fails each call, so a process finds rex there and runs no command of Rex. */
function rexFolder(): string {
  const bin = scratchFolder("lander-bin-");
  writeFileSync(join(bin, "rex"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(bin, "rex"), 0o755);
  return bin;
}

/**
 * The telemetry process of the home folder, with a fake GitHub and a fake harness. Each call to them prints one line: `github`, `deliver`,
 * `start`, or `resume`. The process prints `SIGTERM` when it gets the signal, before the stop of telemetry. GitHub asks for a retry after
 * one second, so telemetry polls one time each second, and no poll is complete. The harness reports idle, or that it asks for a
 * permission when `status` is "permission", and each delivery runs until the file `release` exists, or fails at once when `delivery` is
 * "fail". With `rex`, the process finds a fake rex in `REX_BIN_DIR`, and
 * without it, no place where telemetry looks has rex. `lines` holds each line of the output so far, with each warning.
 */
function telemetryOf(
  home: string,
  { delivery = "release", rex = true, status = "idle" }: { delivery?: "release" | "fail"; rex?: boolean; status?: "idle" | "permission" } = {},
) {
  const script = `
    import { existsSync } from "node:fs";
    import { loadConfig, userConfigFile } from ${JSON.stringify(join(src, "core", "config", "load.ts"))};
    import { openUserDatabase } from ${JSON.stringify(join(src, "core", "database.ts"))};
    import { connectGitHub } from ${JSON.stringify(join(src, "telemetry", "github.ts"))};
    import { stoppable } from ${JSON.stringify(join(src, "harness", "stoppable.ts"))};
    import { runTelemetry } from ${JSON.stringify(join(src, "telemetry", "process", "run.ts"))};
    const home = ${JSON.stringify(home)};
    process.on("SIGTERM", () => console.log("SIGTERM"));
    const never = new Promise(() => undefined);
    const released = new Promise((resolve) => setInterval(() => existsSync(${JSON.stringify(join(home, "release"))}) && resolve(), 20));
    // Each warning goes to stdout, so its line is in order with the lines of the fake harness.
    console.warn = console.log;
    const adapter = {
      start: async () => (console.log("start"), never),
      resume: async () => (console.log("resume"), never),
      deliver: async () => (console.log("deliver"), ${delivery === "fail" ? 'Promise.reject(new Error("The harness refused the prompt."))' : "released"}),
      status: () =>
        stoppable(async function* (stopped) {
          yield ${status === "permission" ? '{ kind: "needs_user", reason: "permission" }' : '{ kind: "idle" }'};
          await stopped;
        }),
      subagents: () => ({ subagents: false }),
    };
    const rateLimited = async () => (console.log("github"), new Response("{}", { status: 429, headers: { "retry-after": "1" } }));
    const github = connectGitHub(async () => "token", rateLimited, Date.now);
    const config = await loadConfig(userConfigFile(home));
    await runTelemetry({ db: openUserDatabase(home), config, home, adapterFor: () => adapter, faultsOf: async () => [], github, now: Date.now, closeTab: async () => undefined });
  `;
  const places = rex ? { REX_BIN_DIR: rexFolder() } : { REX_BIN_DIR: undefined, PATH: "/usr/bin:/bin" };
  const child = Bun.spawn([process.execPath, "-e", script], { env: { ...process.env, HOME: home, ...places }, stdout: "pipe", stderr: "ignore" });
  const lines: string[] = [];
  void (async () => {
    let text = "";
    for await (const chunk of child.stdout) {
      text += new TextDecoder().decode(chunk);
      const parts = text.split("\n");
      text = parts.pop() ?? "";
      lines.push(...parts);
    }
  })();
  return { child, lines };
}

test("after SIGTERM, telemetry starts no new poll and no new delivery, and it exits with 0 when the delivery that runs finishes", async () => {
  const { home, db } = await agentHome();
  const { child, lines } = telemetryOf(home);
  try {
    await until(() => lines.includes("deliver") && lines.filter((line) => line === "github").length >= 2);
    expect(lines[0]).toBe("Telemetry runs. It polls the Issues and PRs of GitHub and Linear every 30 seconds, and the review queue and the options every 5 minutes.");
    child.kill("SIGTERM");
    await until(() => lines.includes("SIGTERM"));
    // A new signal of #14, written by another process, as a poll of a board writes it.
    db.exec("INSERT INTO signal (source_id, step, observed_at, issue_id, origin, fact, action, url) VALUES ('comment', 'review', 2100, 1, 'GitHub', 'alice commented on #14', 'Read it', 'https://github.com/acme/data/issues/14')");
    // Two times the wait that GitHub asks for, and many reads of the database by telemetry.
    await Bun.sleep(2_500);
    writeFileSync(join(home, "release"), "");
    const exit = await Promise.race([child.exited, Bun.sleep(5_000).then(() => "runs after 5 seconds")]);
    expect(lines.slice(lines.indexOf("SIGTERM") + 1)).toEqual([]);
    expect(exit).toBe(0);
    expect(db.query("SELECT signal_id, agent_id, finished FROM delivery").all()).toEqual([{ signal_id: 1, agent_id: 1, finished: 1 }]);
  } finally {
    child.kill("SIGKILL");
    await child.exited;
  }
}, { timeout: 20_000 });

test("a delivery that fails on each read of the agents writes its warning one time", async () => {
  const { home, db } = await agentHome();
  const { child, lines } = telemetryOf(home, { delivery: "fail" });
  const tries = () => lines.filter((line) => line === "deliver").length;
  try {
    await until(() => tries() === 1);
    // Each commit of another process makes telemetry try the delivery again, and the warning of a try comes before the next try.
    for (const [index, source] of ["c2", "c3", "c4"].entries()) {
      db.run("INSERT INTO signal (source_id, step, observed_at, issue_id, origin, fact, action, url) VALUES (?, 'review', 2100, 1, 'GitHub', 'alice commented on #14', 'Read it', 'https://github.com/acme/data/issues/14')", [source]);
      await until(() => tries() >= index + 2);
    }
    expect(lines.filter((line) => line.startsWith("warning: The delivery"))).toEqual(["warning: The delivery to agent 1 failed, and the next status of the agent tries again. Error: The harness refused the prompt."]);
  } finally {
    child.kill("SIGKILL");
    await child.exited;
  }
}, { timeout: 20_000 });

// Each Lander process always looks for rex in /Applications, and CI has no Rex.
test.skipIf(rexAppHere)("telemetry that finds no rex writes one line for it in its log, and delivers to no agent", async () => {
  const { home } = await agentHome();
  const { child, lines } = telemetryOf(home, { rex: false });
  try {
    await until(() => lines.filter((line) => line === "github").length >= 3);
    expect({
      rex: lines.filter((line) => line.startsWith("warning: Telemetry cannot find rex")),
      agents: lines.filter((line) => line === "deliver" || line === "resume"),
    }).toEqual({
      rex: ["warning: Telemetry cannot find rex, so it cannot start or resume agents. It looks on the PATH, in $REX_BIN_DIR, in the folder where the Rex app installs rex, and in Rex.app."],
      agents: [],
    });
  } finally {
    child.kill("SIGKILL");
    await child.exited;
  }
}, { timeout: 20_000 });

test("an agent that starts to need the user while no board is open writes one line in the log, and no line again while it still needs the user", async () => {
  const { home } = await agentHome();
  const { child, lines } = telemetryOf(home, { status: "permission" });
  const skipped = () => lines.filter((line) => line.startsWith("No board is open"));
  try {
    await until(() => skipped().length > 0);
    // Each poll reconciles the agents again, and GitHub makes telemetry poll each second.
    const polls = lines.filter((line) => line === "github").length;
    await until(() => lines.filter((line) => line === "github").length >= polls + 2);
    expect(skipped()).toEqual(["No board is open, so Lander sent no notification: Lander: agent 1 needs you."]);
  } finally {
    child.kill("SIGKILL");
    await child.exited;
  }
}, { timeout: 20_000 });
