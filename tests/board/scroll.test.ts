import { expect, test } from "bun:test";
import * as fc from "fast-check";
import { columnsOf, shownRows, spaced } from "../../src/board/list.ts";
import { type Item, itemsOf, reviewItems, type View } from "../../src/board/tree.ts";
import type { ColumnName } from "../../src/core/config/user-file.ts";
import type { Candidate } from "../../src/core/review-queue.ts";
import type { Work } from "../../src/core/work.ts";
import { defaultColumns, issue, now } from "./issue.ts";

/** A Repo with Issues in a Project and in `No Project`, and with at most one request and one pending create. */
type Shape = { owner: string | null; issues: { project_id: number | null; landed: boolean }[]; request: boolean; create: boolean };
const repo: fc.Arbitrary<Shape> = fc.record({
  owner: fc.constantFrom("acme", "globex", null),
  issues: fc.array(fc.record({ project_id: fc.constantFrom(1, null), landed: fc.boolean() }), { maxLength: 4 }),
  request: fc.boolean(),
  create: fc.boolean(),
});

/** The work of the Repos, where the Repo at 0 has the ID 1 and the name `repo-1`. */
function workOf(repos: Shape[]): Work {
  const ids = (has: "request" | "create") => repos.flatMap((shape, at) => (shape[has] ? [at + 1] : []));
  const value = { id: "c1", title: "Refunds", body: "", labels: [], assignees: [], milestone: null, projects: [], status: null, priority: null, due_date: null };
  return {
    repos: repos.map(({ owner }, at) => ({ id: at + 1, name: `repo-${at + 1}`, owner })),
    projects: [{ id: 1, title: "Billing", url: "" }],
    issues: repos.flatMap(({ issues }, at) =>
      issues.map(({ project_id, landed }, step) => ({ ...issue(10 * (at + 1) + step, "Step", landed ? { kind: "landed", reason: "" } : { kind: "ready", reason: "" }), repo_id: at + 1, project_id })),
    ),
    closed: [],
    requests: ids("request").map((id) => ({ id, repo_id: id, request: "Bump the lockfile", stage: { kind: "started", reason: "" }, older_open: false, merge: null, changed_at: now, agent_id: id })),
    agents: [],
    creates: ids("create").map((id) => ({ id, kind: "create", field: "issue", issue_id: null, repo_id: id, tracker: "github", source: "acme/data", source_id: `create:${id}`, base: null, value, made_at: now, sent_at: null, settled_at: null, outcome: null, reason: null })),
    undelivered: new Set(),
  };
}

const groups = ["owner:acme", "owner:globex", "no-owner", ...[1, 2, 3, 4].flatMap((id) => [`repo:${id}`, `project:${id}:1`, `project:${id}:none`])];
const view: fc.Arbitrary<View> = fc.record({ folded: fc.subarray(groups, { maxLength: 4 }).map((ids) => new Set(ids)), filter: fc.constant(""), closed: fc.boolean() });

/** A PR of `repo-1`, so its review line names a Repo that can have headings. */
const pr: Candidate = { id: 1, repo: "repo-1", github_repo: "acme/data", number: 1, title: "Retry the export", author: "alice", url: "", opened_at: 0, mine: false, of_agent: false, requested: true, reviewed_at: null, teams: [], paths: [], skipped_at: null };

/** What the user sees for each line of the list when it is the top line: the last Repo line above it, when an Issue shows under that Repo, or else the line itself. */
function topLines(rows: (Item | undefined)[]): (Item | undefined)[] {
  let above: Extract<Item, { kind: "repo" }> | undefined;
  return rows.map((row) => {
    if (row?.kind === "repo") above = row;
    if (row === undefined || row.kind === "owner") above = undefined;
    const name = above?.repo;
    return rows.some((other) => other?.kind === "issue" && other.repo === name) ? above : row;
  });
}

test("for any list, selected line, and height, the Repo line with the headings takes the top line from each line under it and from no other, never hides the selected line, shows one time, and the list moves as little as it can", () => {
  fc.assert(
    fc.property(fc.array(repo, { minLength: 1, maxLength: 4 }), view, fc.boolean(), fc.nat(), fc.nat({ max: 40 }), fc.integer({ min: 1, max: 12 }), (repos, shownView, review, pick, seen, height) => {
      const items = [...reviewItems({ pullRequests: review ? [pr] : [], agent: undefined, byHand: [] }, shownView), ...itemsOf(workOf(repos), shownView)];
      const rows = spaced(items);
      const selected = rows.indexOf(items[pick % items.length]);
      const { top, shown } = shownRows(rows, columnsOf(items, new Map(), new Map(), defaultColumns, now, 100).headed, selected, seen, height);

      const firsts = height === 1 ? rows : topLines(rows);
      expect(shown).toEqual([firsts[top], ...rows.slice(top + 1, top + height)]);
      expect(shown[selected - top]).toBe(rows[selected]);
      const repoLines = shown.flatMap((row) => (row?.kind === "repo" ? [row.id] : []));
      expect(repoLines).toEqual([...new Set(repoLines)]);

      // Each top that leaves no free line at the end of the list and shows the selected line.
      const tops = [...Array(Math.max(0, rows.length - height) + 1).keys()].filter((at) => (at === selected ? firsts[at] === rows[at] : at < selected && selected < at + height));
      expect(tops).toContain(top);
      expect(Math.abs(top - seen)).toBe(Math.min(...tops.map((at) => Math.abs(at - seen))));
    }),
    { numRuns: 1000 },
  );
});

test("a Repo line with no heading, because the user hid each column or no Issue has a value in one, covers no line", () => {
  const items = itemsOf(workOf([{ owner: null, issues: [{ project_id: 1, landed: false }, { project_id: 1, landed: false }], request: false, create: false }]), { folded: new Set(), filter: "", closed: false });
  const rows = spaced(items);
  const last = rows.length - 1;
  const firstWith = (columns: readonly ColumnName[]) => shownRows(rows, columnsOf(items, new Map(), new Map(), columns, now, 100).headed, last, 0, 2).shown[0]?.kind;
  expect([firstWith(["phase"]), firstWith([]), firstWith(["labels"])]).toEqual(["repo", "issue", "issue"]);
});
