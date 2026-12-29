import { expect, test } from "bun:test";
import { join } from "node:path";
import { connectDatabase, openDatabase } from "../../../src/core/database.ts";
import { addDelete, deleteEffect, hasLinks, linkLines, moveChoices, readDeleteSubject, rewireLines } from "../../../src/core/sync/delete.ts";
import { readWrites, writeText } from "../../../src/core/sync/write.ts";
import { readIssueValues } from "../../../src/core/sync/values.ts";
import { scratchFolder } from "../../scratch.ts";

const repos = [{ name: "data", github: ["acme/data"], linear: ["DATA"] }];

/**
 * The GitHub Issue #12 "Ledger" of acme/data with its links: its parent #1, which is closed, its blockers #3 and #4, the closed blocker
 * #5, which is no link, the blocker #6 of acme/old, a source that the config does not name, which is no link, the Issues #3, #7, and #8
 * that it blocks, where #4 blocks #7 already, its sub-issue #9, the closed sub-issue #10, and the sub-issue #20 of the Repo web, which the
 * config does not name. An agent works on #12. The GitHub Project Billing has #7 and #8, the closed #10, which the board does not show,
 * the closed #11, which an agent works on, #6 of acme/old, and #20 of web, and #8 is in Next too. The Linear Project Import has DATA-30
 * and DATA-31, and the Linear Project Archive has none. A Linear Issue DATA-32 has no link.
 */
function linked(db = openDatabase(":memory:")) {
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data'), (2, 'web');
    INSERT INTO project (id, tracker, source_id, title, url) VALUES (1, 'github', 'p1', 'Billing', 'u'), (2, 'github', 'p2', 'Next', 'u'), (3, 'linear', 'lp1', 'Import', 'u'), (4, 'linear', 'lp3', 'Archive', 'u');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, parent_id) VALUES
      (1, 1, 'github', 'acme/data', 'i1', '#1', 'Billing', '', 'u', 'closed', NULL),
      (3, 1, 'github', 'acme/data', 'i3', '#3', 'Export', '', 'u', 'open', NULL),
      (4, 1, 'github', 'acme/data', 'i4', '#4', 'Import', '', 'u', 'open', NULL),
      (5, 1, 'github', 'acme/data', 'i5', '#5', 'Old', '', 'u', 'closed', NULL),
      (6, 1, 'github', 'acme/old', 'i6', '#6', 'Legacy', '', 'u', 'open', NULL),
      (12, 1, 'github', 'acme/data', 'i12', '#12', 'Ledger', '', 'u', 'open', 1),
      (7, 1, 'github', 'acme/data', 'i7', '#7', 'Refunds', '', 'u', 'open', NULL),
      (8, 1, 'github', 'acme/data', 'i8', '#8', 'Audit', '', 'u', 'open', NULL),
      (9, 1, 'github', 'acme/data', 'i9', '#9', 'Tax', '', 'u', 'open', 12),
      (10, 1, 'github', 'acme/data', 'i10', '#10', 'Done', '', 'u', 'closed', 12),
      (11, 1, 'github', 'acme/data', 'i11', '#11', 'Spec', '', 'u', 'closed', NULL),
      (20, 2, 'github', 'acme/web', 'i20', '#20', 'Page', '', 'u', 'open', 12),
      (30, 1, 'linear', 'DATA', 'lin-30', 'DATA-30', 'Parse', '', 'u', 'open', NULL),
      (31, 1, 'linear', 'DATA', 'lin-31', 'DATA-31', 'Load', '', 'u', 'open', NULL),
      (32, 1, 'linear', 'DATA', 'lin-32', 'DATA-32', 'Clean', '', 'u', 'open', NULL);
    INSERT INTO blocked_by (issue_id, blocker_id) VALUES (12, 3), (12, 4), (12, 5), (12, 6), (3, 12), (7, 12), (7, 4), (8, 12), (20, 12);
    INSERT INTO issue_project (issue_id, project_id, position) VALUES (7, 1, 0), (8, 1, 0), (8, 2, 1), (10, 1, 0), (11, 1, 0), (6, 1, 0), (20, 1, 0), (30, 3, 0), (31, 3, 0);
    INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES
      ('github', 'acme/data', 'project', NULL, 'p1', 'Billing'), ('github', 'acme/data', 'project', NULL, 'p2', 'Next'),
      ('linear', 'DATA', 'project', NULL, 'lp1', 'Import'), ('linear', 'DATA', 'project', NULL, 'lp2', 'Export');
    INSERT INTO agent (id, repo_id, harness, block, folder, started_at) VALUES
      (1, 1, 'flywheel', 'block:1', '/tmp/lander-1', 1), (2, 1, 'flywheel', 'block:2', '/tmp/lander-2', 2);
    INSERT INTO work (agent_id, issue_id) VALUES (1, 12), (2, 11);
  `);
  const issue = (id: number) => readDeleteSubject(db, { kind: "issue", id }, repos);
  const project = (id: number) => readDeleteSubject(db, { kind: "project", id }, repos);
  return { db, issue, project };
}

const keys = (issues: readonly { key: string }[]) => issues.map(({ key }) => key);

test("the subject of a delete names each link to an Issue in a source of the config, each blocker open, the parent and each sub-issue in any state, each member that the board shows, and each agent that runs on it", () => {
  const { db, issue, project } = linked();
  const ledger = issue(12);
  expect(ledger.issue).toEqual(readIssueValues(db, 12));
  expect(ledger.issue.values.parent).toEqual({ id: "i1", key: "#1" });
  expect({ blockers: keys(ledger.links.blockers), blocking: keys(ledger.links.blocking), parent: ledger.links.parent?.key, children: keys(ledger.links.children) }).toEqual({
    blockers: ["#3", "#4"],
    blocking: ["#3", "#7", "#8"],
    parent: "#1",
    children: ["#9", "#10"],
  });
  expect(ledger.agent?.id).toBe(1);
  expect(linkLines(ledger)).toEqual(["Blocked by #3 Export, #4 Import", "Blocks #3 Export, #7 Refunds, #8 Audit", "Parent #1 Billing", "Sub-issues #9 Tax, #10 Done", "Agent #12 Ledger"]);
  expect(deleteEffect(ledger)).toBe("GitHub deletes #12 for good, and only an admin of acme/data can delete it.");
  expect(hasLinks(ledger)).toBe(true);
  const clean = issue(32);
  expect([hasLinks(clean), linkLines(clean), clean.agent]).toEqual([false, [], null]);
  expect(deleteEffect(clean)).toBe("Linear moves DATA-32 to the trash for 30 days, with each of its sub-issues.");
  const billing = project(1);
  expect(billing.project).toEqual({ id: 1, tracker: "github", source_id: "p1", title: "Billing" });
  expect(keys(billing.members)).toEqual(["#7", "#8", "#11"]);
  expect(linkLines(billing)).toEqual(["Issues #7 Refunds, #8 Audit, #11 Spec", "Agent #11 Spec"]);
  expect(deleteEffect(billing)).toBe('GitHub deletes the Project "Billing", and its Issues stay, with no item in it. Lander cannot count its Issues in Repos that Lander does not track.');
  expect(deleteEffect(project(3))).toBe('Linear moves the Project "Import" to the trash, and archives each of its Issues. Lander cannot count its Issues in Repos that Lander does not track.');
  expect(moveChoices(db, billing)).toEqual([{ id: "p2", name: "Next" }]);
  expect([hasLinks(project(4)), linkLines(project(4))]).toEqual([false, []]);
  expect(() => readDeleteSubject(db, { kind: "project", id: 99 }, repos)).toThrow("No Project has the ID 99.");
});

test("a commit of another connection waits until the subject of a delete is read, so no commit tears the subject", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const { db, issue } = linked(openDatabase(path));
  const telemetry = connectDatabase(path);
  telemetry.exec("PRAGMA busy_timeout = 0");
  const query = db.query.bind(db);
  const commits: string[] = [];
  db.query = ((sql: string) => {
    try {
      telemetry.run("INSERT INTO issue (repo_id, tracker, source, source_id, key, title, body, url, state, parent_id) VALUES (1, 'github', 'acme/data', ?, '#90', 'New', '', 'u', 'open', 12)", [crypto.randomUUID()]);
      commits.push("done");
    } catch (error) {
      commits.push((error as { code: string }).code);
    }
    return query(sql);
  }) as typeof db.query;
  const ledger = issue(12);
  db.query = query;
  // The read starts with its first statement, so each commit before it lands, and each commit after it waits until the read ends.
  const landed = commits.indexOf("SQLITE_BUSY");
  expect(landed).toBeGreaterThan(0);
  expect(commits.slice(landed).every((commit) => commit === "SQLITE_BUSY")).toBe(true);
  expect(keys(ledger.links.children)).toEqual(["#9", "#10", ...commits.slice(0, landed).map(() => "#90")]);
  expect(issue(12).links.children).toEqual(ledger.links.children);
  telemetry.close();
  db.close();
});

test("the re-wire of an Issue gives each Issue that it blocks each of its blockers, also one that blocks it already, and moves each sub-issue to its parent, before the delete", () => {
  const { db, issue } = linked();
  const ledger = issue(12);
  expect(rewireLines(ledger, "rewire")).toEqual([
    "#3 gets the blocker #4",
    "#7 gets the blocker #3",
    "#7 gets the blocker #4",
    "#8 gets the blocker #3",
    "#8 gets the blocker #4",
    "#9 moves to the parent #1",
    "#10 moves to the parent #1",
  ]);
  const ids = addDelete(db, ledger, "rewire", 50);
  const writes = readWrites(db, { ids });
  expect(writes.map((write) => [write.issue_id, writeText(write)])).toEqual([
    [3, "add blocker #4"],
    [7, "add blocker #3"],
    [7, "add blocker #4"],
    [8, "add blocker #3"],
    [8, "add blocker #4"],
    [9, "parent #1"],
    [10, "parent #1"],
    [12, "delete"],
  ]);
  expect(writes.map(({ id }) => id)).toEqual(ids);
  expect(writes.every(({ outcome, made_at }) => outcome === null && made_at === 50)).toBe(true);
  expect(writes.slice(0, -1).every(({ source_id }) => source_id.startsWith("edit:"))).toBe(true);
  expect(writes.find((write) => write.field === "parent")?.base).toEqual({ id: "i12", key: "#12" });
  expect(writes.find((write) => write.issue_id === 7)?.base).toEqual([{ id: "i4", key: "#4" }, { id: "i12", key: "#12" }]);
  expect(writes.at(-1)).toMatchObject({
    field: "issue",
    kind: "delete",
    issue_id: 12,
    repo_id: 1,
    tracker: "github",
    source: "acme/data",
    source_id: expect.stringMatching(/^delete:/),
    // The sub-issues #9 and #10 move to #1 first, so the delete drops no link of them.
    base: { blockers: [{ id: "i3", key: "#3" }, { id: "i4", key: "#4" }], blocking: [{ id: "i3", key: "#3" }, { id: "i7", key: "#7" }, { id: "i8", key: "#8" }], parent: { id: "i1", key: "#1" }, children: [] },
    value: { rewire: ids.slice(0, -1) },
  });
  db.run("UPDATE issue SET parent_id = NULL WHERE id = 12");
  expect(rewireLines(issue(12), "rewire").at(-1)).toBe("#10 moves to no parent");
});

test("a delete that keeps the links queues only the delete, with each link that the user saw as its base, and the delete of a Project takes its Tracker from the Project", () => {
  const { db, issue, project } = linked();
  const [id, ...others] = addDelete(db, issue(12), "keep", 50);
  expect(others).toEqual([]);
  expect(readWrites(db, { ids: [id ?? 0] })[0]).toMatchObject({ kind: "delete", value: { rewire: [] }, base: { children: [{ id: "i9", key: "#9" }, { id: "i10", key: "#10" }], parent: { id: "i1", key: "#1" } } });
  const [projectDelete] = readWrites(db, { ids: addDelete(db, project(1), "keep", 51) });
  expect(projectDelete).toMatchObject({
    field: "project",
    kind: "delete",
    issue_id: null,
    repo_id: null,
    source: null,
    tracker: "github",
    project: { id: 1, source_id: "p1", title: "Billing" },
    base: { members: [{ id: "i7", key: "#7" }, { id: "i8", key: "#8" }, { id: "i11", key: "#11" }] },
    value: { rewire: [] },
  });
  if (projectDelete === undefined) throw new Error("The delete of Billing is a write.");
  expect(db.query("SELECT tracker FROM write WHERE id = ?").get(projectDelete.id)).toEqual({ tracker: null });
  expect(writeText(projectDelete)).toBe('delete the Project "Billing"');
});

test("the re-wire of a GitHub Project moves each member to the Project to move to and out of the deleted Project, and the re-wire of a Linear Project sets the Project of each member, so the delete drops no member", () => {
  const { db, project } = linked();
  const next = { id: "p2", name: "Next" };
  expect(rewireLines(project(1), { moveTo: next })).toEqual([
    '#7 moves to the Project "Next"',
    '#7 moves out of the Project "Billing"',
    '#8 moves out of the Project "Billing"',
    '#11 moves to the Project "Next"',
    '#11 moves out of the Project "Billing"',
  ]);
  expect(rewireLines(project(1), { moveTo: null })).toEqual(['#7 moves out of the Project "Billing"', '#8 moves out of the Project "Billing"', '#11 moves out of the Project "Billing"']);
  const github = readWrites(db, { ids: addDelete(db, project(1), { moveTo: next }, 50) });
  const billing = { id: "p1", name: "Billing" };
  expect(github.map(({ issue_id, field, kind, value }) => ({ issue_id, field, kind, value }))).toEqual([
    { issue_id: 7, field: "projects", kind: "add", value: next },
    { issue_id: 7, field: "projects", kind: "remove", value: billing },
    { issue_id: 8, field: "projects", kind: "remove", value: billing },
    { issue_id: 11, field: "projects", kind: "add", value: next },
    { issue_id: 11, field: "projects", kind: "remove", value: billing },
    { issue_id: null, field: "project", kind: "delete", value: { rewire: github.slice(0, -1).map(({ id }) => id) } },
  ]);
  expect(github.at(-1)?.base).toEqual({ members: [] });
  const out = readWrites(db, { ids: addDelete(db, project(3), { moveTo: null }, 51) });
  expect(out.map((write) => [write.issue_id, writeText(write)])).toEqual([[30, "Project none"], [31, "Project none"], [null, 'delete the Project "Import"']]);
  expect(out.at(-1)?.base).toEqual({ members: [] });
  db.run("UPDATE write SET settled_at = 1, outcome = 'skipped', reason = 'r' WHERE field = 'project'");
  expect(rewireLines(project(3), { moveTo: { id: "lp2", name: "Export" } })).toEqual(['DATA-30 moves to the Project "Export"', 'DATA-31 moves to the Project "Export"']);
});

test("a second delete of a target with a pending delete, and a move to the same Project or to a Project that a source does not offer, each throw the reason and add no write", () => {
  const { db, issue, project } = linked();
  addDelete(db, issue(12), "keep", 50);
  addDelete(db, project(1), "keep", 50);
  const count = () => db.query("SELECT count(*) AS count FROM write").get();
  expect(count()).toEqual({ count: 2 });
  expect(() => addDelete(db, issue(12), "rewire", 51)).toThrow("A delete of #12 is pending already.");
  expect(() => addDelete(db, project(1), { moveTo: { id: "p2", name: "Next" } }, 51)).toThrow('A delete of the Project "Billing" is pending already.');
  expect(() => addDelete(db, project(3), { moveTo: { id: "lp1", name: "Import" } }, 51)).toThrow('The Issues of the Project "Import" cannot move to the same Project.');
  expect(() => addDelete(db, project(3), { moveTo: { id: "lp9", name: "Gone" } }, 51)).toThrow('There is no Project "Gone" in the Linear team DATA.');
  expect(count()).toEqual({ count: 2 });
});
