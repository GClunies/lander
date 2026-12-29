import { expect, test } from "bun:test";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { claimIssues, claimTakeover, isAlive, releaseIssues, releaseTakeover } from "../../../src/core/agent.ts";
import { openDatabase } from "../../../src/core/database.ts";
import { readIssueValues } from "../../../src/core/sync/values.ts";
import { addEdit } from "../../../src/core/sync/write.ts";
import { prepareAgent, type Target } from "../../../src/telemetry/agent.ts";
import { billing, held, madeIn, scene, settled, startAgent } from "../scene.ts";

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

const refusal = (run: Promise<unknown>) => run.then(() => "started", (error: Error) => error.message);
const project: Target = { kind: "project", reference: "Billing", repo: undefined };

/** A database with the Repo data and its open Issues 1, 2, and 3, where the agent 9 has the Issue 3. */
function examples() {
  const db = openDatabase(":memory:");
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (1, 1, 'github', 'acme/data', 'i1', '#1', 'One', '', 'u1', 'open'),
      (2, 1, 'github', 'acme/data', 'i2', '#2', 'Two', '', 'u2', 'open'),
      (3, 1, 'github', 'acme/data', 'i3', '#3', 'Three', '', 'u3', 'open');
    INSERT INTO agent (id, repo_id, harness) VALUES (9, 1, 'fake');
    INSERT INTO work (id, agent_id, issue_id) VALUES (9, 9, 3);
  `);
  return db;
}

const claims = (db: ReturnType<typeof examples>) => db.query("SELECT issue_id, pid FROM issue_claim ORDER BY issue_id").all();

test("a claim of Issues holds each Issue for a process that runs, takes all or none, a stopped process loses it, and an Issue of an agent gets no claim", () => {
  const db = examples();
  const alive = new Set([1, 2]);
  const claim = (pid: number, ids: number[]) => claimIssues(db, ids, pid, (other) => alive.has(other));
  expect(claim(1, [1])).toEqual({ kind: "claimed" });
  expect([claim(2, [1]), claim(1, [1]), claim(2, [2, 1])]).toEqual([
    { kind: "starting", issue_id: 1 },
    { kind: "starting", issue_id: 1 },
    { kind: "starting", issue_id: 1 },
  ]);
  // The refused claim of the Issues 2 and 1 claims neither of them.
  expect(claims(db)).toEqual([{ issue_id: 1, pid: 1 }]);
  expect(claim(2, [2, 3])).toEqual({ kind: "taken", issue_id: 3, agent_id: 9 });
  expect(claims(db)).toEqual([{ issue_id: 1, pid: 1 }]);

  // The process 1 stopped during its start, so its claim is stale. The process 2 then runs two starts, one of each Issue.
  alive.delete(1);
  expect([claim(2, [1]), claim(2, [2])]).toEqual([{ kind: "claimed" }, { kind: "claimed" }]);
  releaseIssues(db, [1, 2], 1);
  expect(claims(db)).toEqual([
    { issue_id: 1, pid: 2 },
    { issue_id: 2, pid: 2 },
  ]);
  // The start of the Issue 1 ends, and the start of the Issue 2 keeps its claim.
  releaseIssues(db, [1], 2);
  expect(claims(db)).toEqual([{ issue_id: 2, pid: 2 }]);
  releaseIssues(db, [2], 2);
  expect(claims(db)).toEqual([]);
});

test("a move and a start of one Linear Issue exclude each other: a start that runs refuses the move, and a pending move refuses each claim until it settles", () => {
  const db = examples();
  db.exec(`
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (4, 1, 'linear', 'DATA', 'l4', 'DATA-4', 'Four', '', 'u4', 'open');
    INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES ('linear', 'OPS', 'team', NULL, 't2', 'Operations');
  `);
  const claim = (ids: number[]) => claimIssues(db, ids, process.pid, isAlive);
  const move = () => addEdit(db, readIssueValues(db, 4), { field: "team", kind: "set", value: "OPS" }, 1);
  expect(claim([4])).toEqual({ kind: "claimed" });
  expect(move).toThrow("DATA-4 has an agent. End the agent first, then move the Issue.");
  // The start stopped during its start, as no process has the largest ID, so its claim is stale and the move goes in.
  db.run("UPDATE issue_claim SET pid = ?", [2 ** 31 - 1]);
  const write = move();
  expect([claim([4]), claim([1, 4])]).toEqual([
    { kind: "moving", issue_id: 4 },
    { kind: "moving", issue_id: 4 },
  ]);
  expect(claims(db)).toEqual([{ issue_id: 4, pid: 2 ** 31 - 1 }]);
  db.run("UPDATE write SET settled_at = 2, outcome = 'done' WHERE id = ?", [write]);
  expect(claim([4])).toEqual({ kind: "claimed" });
});

test("a claim of a takeover holds the PR in any case of its repository for a process that runs, a stopped process loses it, and a PR that Lander follows gets no claim", () => {
  const db = examples();
  const alive = new Set([1, 2]);
  const claim = (pid: number, github_repo = "acme/data", number = 7) => claimTakeover(db, { github_repo, number }, pid, (other) => alive.has(other)).kind;
  expect(claim(1, "Acme/Data")).toBe("claimed");
  expect([claim(2), claim(1, "ACME/data"), claim(2, "acme/data", 8)]).toEqual(["starting", "starting", "claimed"]);
  expect(db.query("SELECT github_repo, number, pid FROM takeover_claim ORDER BY number").all()).toEqual([
    { github_repo: "acme/data", number: 7, pid: 1 },
    { github_repo: "acme/data", number: 8, pid: 2 },
  ]);

  // The process 1 stopped during its start, so its claim is stale.
  alive.delete(1);
  expect(claim(2)).toBe("claimed");
  releaseTakeover(db, { github_repo: "acme/data", number: 7 }, 1);
  expect(claim(1)).toBe("starting");
  releaseTakeover(db, { github_repo: "Acme/Data", number: 7 }, 2);
  // The takeover of PR 8 by the same process keeps its claim.
  expect(db.query("SELECT github_repo, number, pid FROM takeover_claim").all()).toEqual([{ github_repo: "acme/data", number: 8, pid: 2 }]);
  releaseTakeover(db, { github_repo: "acme/data", number: 8 }, 2);
  expect(db.query("SELECT count(*) AS n FROM takeover_claim").get()).toEqual({ n: 0 });

  db.run("INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES ('Acme/Data', 7, 'change', 9, 0, '', 0, 'open')");
  expect(claim(2, "acme/DATA")).toBe("followed");
  expect(db.query("SELECT count(*) AS n FROM takeover_claim").get()).toEqual({ n: 0 });
});

test("an Issue start and a Project start that holds the Issue give one agent: the loser makes nothing and claims no other Issue, and the winning Project has the Issues that it prepared", async () => {
  const { repo, db, starts, openTabs, control } = await billing();
  const workOf = (id: number) => db.query<{ issue_id: number }, [number]>("SELECT issue_id FROM work WHERE agent_id = ? ORDER BY issue_id").all(id).map(({ issue_id }) => issue_id);

  // The Issue start holds #22, so the Project start fails, and its other Issues stay free.
  const issue = held(control);
  const [byIssue, byProject] = await Promise.all([prepareAgent(issue.control, { kind: "issue", reference: "#22" }), prepareAgent(control, project)]);
  const issueStarted = byIssue.start();
  await until(() => issue.checks() === 1);
  expect(await refusal(byProject.start())).toBe("The Project Billing did not start, because a start of #22 is in progress. Try again: the start reads the Issues of the Project again.");
  expect(db.query("SELECT issue_id FROM issue_claim").all()).toEqual([{ issue_id: 22 }]);
  expect({ starts: starts.length, made: await madeIn(repo) }).toEqual({ starts: 0, made: { worktrees: 0, branches: [] } });
  issue.release();
  const { id: issueAgent } = await settled(issueStarted);
  expect(workOf(issueAgent)).toEqual([22]);

  // A Project start that holds the Issues it prepared wins over a second start of the Project and an Issue start.
  const projectHeld = held(control);
  const [winner, loser, lateIssue] = await Promise.all([prepareAgent(projectHeld.control, project), prepareAgent(control, project), prepareAgent(control, { kind: "issue", reference: "#23" })]);
  const projectStarted = winner.start();
  await until(() => projectHeld.checks() === 1);
  expect(await refusal(loser.start())).toBe("The Project Billing did not start, because a start of #21 is in progress. Try again: the start reads the Issues of the Project again.");
  expect(await refusal(lateIssue.start())).toBe("A start of #23 is in progress. Try again when it ends.");
  expect(db.query("SELECT issue_id FROM issue_claim ORDER BY issue_id").all()).toEqual([{ issue_id: 21 }, { issue_id: 23 }]);
  expect({ starts: starts.length, made: await madeIn(repo) }).toEqual({ starts: 1, made: { worktrees: 1, branches: ["lander/22"] } });
  projectHeld.release();
  const { id: projectAgent } = await settled(projectStarted);
  expect(workOf(projectAgent)).toEqual([21, 23]);
  expect({ tabs: openTabs().length, made: await madeIn(repo), claims: db.query("SELECT * FROM issue_claim").all() }).toEqual({
    tabs: 2,
    made: { worktrees: 2, branches: ["lander/22", "lander/billing-rs"] },
    claims: [],
  });
});

test("a start holds its claim until its tab fails to start, and then writes no row and releases its claim, so the user can try again", async () => {
  const { repo, origin, db, starts, openTabs, control } = await scene();
  const adapter = control.adapterFor("flywheel");
  const opening = Promise.withResolvers<never>();
  let opens = 0;
  const start = () => {
    opens += 1;
    return opening.promise;
  };
  const failing = { ...control, adapterFor: () => ({ ...adapter, start }) };
  const first = refusal((await prepareAgent(failing, { kind: "issue", reference: "#14" })).start());
  await until(() => opens === 1);
  // The first start made its worktree and waits for its tab, so a second start of the Issue makes nothing.
  expect(await refusal((await prepareAgent(control, { kind: "issue", reference: "#14" })).start())).toBe("A start of #14 is in progress. Try again when it ends.");
  expect({ starts: starts.length, made: await madeIn(repo) }).toEqual({ starts: 0, made: { worktrees: 1, branches: ["lander/14"] } });
  opening.reject(new Error("Rex could not open the tab."));
  expect(await first).toBe("Rex could not open the tab.");
  expect([db.query("SELECT id FROM agent").all(), db.query("SELECT id FROM work").all(), db.query("SELECT * FROM issue_claim").all(), openTabs()]).toEqual([[], [], [], []]);
  // The start that failed left its worktree, and the next start uses it again as it is, with no fetch, so it needs no origin.
  const left = (await Bun.$`git -C ${repo} rev-parse lander/14`.text()).trim();
  renameSync(origin, `${origin}.moved`);
  const { id } = await startAgent(control, { kind: "issue", reference: "#14" });
  expect((await Bun.$`git -C ${starts[0]?.folder ?? ""} rev-parse HEAD`.text()).trim()).toBe(left);
  expect(db.query("SELECT agent_id, issue_id FROM work").all()).toEqual([{ agent_id: id, issue_id: 1 }]);
  expect({ tabs: openTabs().length, made: await madeIn(repo) }).toEqual({ tabs: 1, made: { worktrees: 1, branches: ["lander/14"] } });
});

const issue14: Target = { kind: "issue", reference: "#14" };

test("two starts of one Issue through two connections give one agent in one tab, and the second says that a start is in progress and makes nothing", async () => {
  const { home, repo, db, starts, openTabs, control } = await scene();
  const file = join(home, "lander.db");
  db.run(`VACUUM INTO '${file}'`);
  const holding = held(control);
  const first = { ...holding.control, db: openDatabase(file) };
  const second = { ...holding.control, db: openDatabase(file) };
  const [one, two] = await Promise.all([prepareAgent(first, issue14), prepareAgent(second, issue14)]);

  const started = one.start();
  await until(() => holding.checks() === 1);
  expect(await refusal(two.start())).toBe("A start of #14 is in progress. Try again when it ends.");
  expect({ checks: holding.checks(), starts: starts.length, made: await madeIn(repo) }).toEqual({ checks: 1, starts: 0, made: { worktrees: 0, branches: [] } });

  holding.release();
  const { id } = await settled(started);
  expect({ tabs: openTabs().length, made: await madeIn(repo) }).toEqual({ tabs: 1, made: { worktrees: 1, branches: ["lander/14"] } });
  expect(second.db.query("SELECT id FROM agent").all()).toEqual([{ id }]);
  expect(second.db.query("SELECT agent_id, issue_id FROM work").all()).toEqual([{ agent_id: id, issue_id: 1 }]);
  expect(second.db.query("SELECT * FROM issue_claim").all()).toEqual([]);
});
