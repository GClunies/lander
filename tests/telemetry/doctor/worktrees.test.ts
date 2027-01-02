import { expect, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadUserConfig, userConfigFile } from "../../../src/core/config/load.ts";
import type { RepoEntry } from "../../../src/core/config/user-file.ts";
import { prepareAgent } from "../../../src/telemetry/agent.ts";
import { agentFaults, doctorFindings } from "../../../src/telemetry/doctor/doctor.ts";
import { fakeMac } from "../fake-mac.ts";
import { madeIn, repoWithOrigin, scene, settled, startAgent } from "../scene.ts";

const gibibyte = 1024 ** 3;

test("a disk of the data folder with less than 5 GiB free is a fault of lander doctor and of an agent start, also with a bad config.toml, and the free space is read from the nearest folder that exists", async () => {
  using mac = fakeMac();
  const read: string[] = [];
  const disk = (free: number) => ({
    ...mac.env,
    freeBytes: async (folder: string) => {
      read.push(folder);
      return free;
    },
  });
  const repo: RepoEntry = { name: "repo", path: mac.repo, github: [], linear: [] };
  const faults = async (free: number) => agentFaults(await loadUserConfig(userConfigFile(mac.home)), { ...repo, branch_prefix: undefined }, disk(free));
  const full = (free: string) => ({ fault: `The disk of ${dirname(mac.worktrees)} has ${free} GiB free, less than 5 GiB.`, repair: `du -sh '${mac.worktrees}'/*/*` });
  // The data folder does not exist before the first run of Lander, so the read is of the home folder.
  expect(await faults(5 * gibibyte - 1)).toEqual([{ fault: "Telemetry does not run.", repair: "lander" }, full("4.9")]);
  expect(read).toEqual([mac.home]);

  mac.telemetry();
  expect(await faults(5 * gibibyte - 1)).toEqual([full("4.9")]);
  expect(await doctorFindings(disk(5 * gibibyte - 1))).toEqual({ faults: [full("4.9")], notes: [mac.noWorktreeNote] });
  expect(read.at(-1)).toBe(dirname(mac.worktrees));
  expect(await faults(5 * gibibyte)).toEqual([]);
  expect(await doctorFindings(disk(5 * gibibyte))).toEqual({ faults: [], notes: [mac.noWorktreeNote] });

  const config = userConfigFile(mac.home);
  mac.write(config, "[chat]\nheight_percent = 40\n");
  expect(await doctorFindings(disk(0))).toEqual({
    faults: [
      {
        fault: `${config}: chat must be one of the keys "agent", "harness", "notifications", "gates", "review_queue", "repos", "board", "linear", "theme", "release_check_minutes".`,
        repair: `$EDITOR '${config}'`,
      },
      full("0"),
    ],
    notes: [mac.noWorktreeNote],
  });
});

test("a disk with less than 5 GiB free stops the start with the disk fault and its repair, before it makes a worktree, a branch, a tab, or a row", async () => {
  const { repo, db, starts, control } = await scene();
  // The fake Mac gives a gh that is signed in, a rex whose server runs, the program of the harness, and telemetry, so the disk is the one fault.
  using mac = fakeMac();
  mac.telemetry();
  const env = { ...mac.env, freeBytes: async () => 4 * gibibyte };
  const failure = await startAgent({ ...control, home: mac.home, faultsOf: (config, entry) => agentFaults(config, entry, env) }, { kind: "issue", reference: "#14" }).then(
    () => "started",
    (error: Error) => error.message,
  );
  expect(failure).toBe(`The agent did not start. The disk of ${dirname(mac.worktrees)} has 4 GiB free, less than 5 GiB. Repair: du -sh '${mac.worktrees}'/*/*`);
  expect(starts).toEqual([]);
  expect(existsSync(join(mac.worktrees, "data", "14"))).toBe(false);
  expect(await madeIn(repo)).toEqual({ worktrees: 0, branches: [] });
  expect(db.query("SELECT id FROM agent").all()).toEqual([]);
});

test("lander doctor notes the count of the worktrees and of the branches under the branch prefix of each Repo that git reads, and the note is no fault", async () => {
  using mac = fakeMac();
  mac.telemetry();
  mac.program("git", `exec '${Bun.which("git")}' "$@"`);
  const repoWith = async (path: string, branches: string[]) => {
    await repoWithOrigin(path);
    for (const branch of branches) await Bun.$`git -C ${path} branch ${branch}`;
  };
  // A branch of an earlier prefix, for example lander/3, does not count.
  await repoWith(mac.repo, ["gclunies/14", "gclunies/fix-the-typo", "gclunies-old", "lander/3"]);
  const web = join(mac.root, "web");
  await repoWith(web, ["web-7", "web/8", "gclunies/9"]);
  mac.write(join(web, ".lander.toml"), 'rungs = []\nbranch_prefix = "web-"\n');
  // A Repo that is no git repo has no count.
  const plain = join(mac.root, "plain");
  mac.write(join(plain, ".lander.toml"), "rungs = []\n");
  mac.write(userConfigFile(mac.home), `[agent]\nbranch_prefix = "gclunies/"\n${[mac.repo, web, plain].map((path) => `[[repos]]\npath = "${path}"\n`).join("")}`);
  for (const folder of ["repo/14", "repo/fix-the-typo", "web/review-acme-web-3"]) mkdirSync(join(mac.worktrees, folder), { recursive: true });
  mac.write(join(mac.worktrees, "repo.lock"), "");

  expect(await doctorFindings(mac.env)).toEqual({
    faults: [],
    notes: [{ note: `The folder ${mac.worktrees} holds 3 worktrees, the Repo repo has 2 gclunies/* branches, and the Repo web has 1 web-* branch.`, check: `du -sh '${mac.worktrees}'/*/*` }],
  });
});

test("a branch prefix that git refuses is a fault of lander doctor that names its key and its file, one time for each file", async () => {
  using mac = fakeMac();
  mac.telemetry();
  mac.program("git", `exec '${Bun.which("git")}' "$@"`);
  const web = join(mac.root, "web");
  const plain = join(mac.root, "plain");
  const webFile = join(web, ".lander.toml");
  mac.write(webFile, 'rungs = []\nbranch_prefix = "a b/"\n');
  mac.write(join(plain, ".lander.toml"), "rungs = []\n");
  const config = userConfigFile(mac.home);
  // The Repos repo and plain take the prefix of config.toml, so they share one fault.
  mac.write(config, `[agent]\nbranch_prefix = "bad..prefix/"\n${[mac.repo, web, plain].map((path) => `[[repos]]\npath = "${path}"\n`).join("")}`);
  expect((await doctorFindings(mac.env)).faults).toEqual([
    { fault: `${config}: agent.branch_prefix must be a branch prefix that git accepts, and git refuses the branch "bad..prefix/x".`, repair: `$EDITOR '${config}'` },
    { fault: `${webFile}: branch_prefix must be a branch prefix that git accepts, and git refuses the branch "a b/x".`, repair: `$EDITOR '${webFile}'` },
  ]);
});

test("a branch prefix that git refuses stops the start with its fault and its repair, also after a fix of the file while the start waits for its yes, before it makes a worktree, a branch, a tab, or a row", async () => {
  const { repo, db, starts, control } = await scene("", 'rungs = []\nbranch_prefix = "bad..prefix/"\n');
  using mac = fakeMac();
  mac.telemetry();
  mac.program("git", `exec '${Bun.which("git")}' "$@"`);
  const prepared = await prepareAgent({ ...control, home: mac.home, faultsOf: (config, entry) => agentFaults(config, entry, mac.env) }, { kind: "issue", reference: "#14" });
  // The start names its branch with the prefix of the Repo that it read, so the check of that prefix stops it.
  const file = join(repo, ".lander.toml");
  await Bun.write(file, 'rungs = []\nbranch_prefix = "feat-"\n');
  const failure = await settled(prepared.start()).then(
    () => "started",
    (error: Error) => error.message,
  );
  expect(failure).toBe(`The agent did not start. ${file}: branch_prefix must be a branch prefix that git accepts, and git refuses the branch "bad..prefix/x". Repair: $EDITOR '${file}'`);
  expect(starts).toEqual([]);
  expect(existsSync(join(mac.worktrees, "data", "14"))).toBe(false);
  expect((await madeIn(repo)).worktrees).toBe(0);
  expect((await Bun.$`git -C ${repo} branch --list ${"bad*"}`.text()).trim()).toBe("");
  expect(db.query("SELECT id FROM agent").all()).toEqual([]);
});
