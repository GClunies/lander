import { expect, test } from "bun:test";
import { itemText, type Line } from "../../src/board/lines.ts";
import { columnsOf, itemLine, previewLines, spaced } from "../../src/board/list.ts";
import { type Item, itemsOf, type View } from "../../src/board/tree.ts";
import type { Stage } from "../../src/core/stage.ts";
import type { IssueWork, Work } from "../../src/core/work.ts";

const now = 1_000_000_000;
const text = (line: Line) => line.parts.map((part) => part.text).join("").trimEnd();
const ready: Stage = { kind: "ready", reason: "no agent yet" };
const landed: Stage = { kind: "landed", reason: "QA passed on prod" };

function issue(id: number, repoId: number, stage: Stage = ready): IssueWork {
  return { id, repo_id: repoId, project_id: null, key: `#${id}`, title: `Step ${id}`, url: `https://github.com/acme/data/issues/${id}`, stage, older_open: false, merge: null, changed_at: now, agent_id: null, write_pending: false, status: null };
}

/** Two Repos of GClunies, two of crexi, and one Repo with no GitHub repository, in no order. */
const work: Work = {
  repos: [
    { id: 1, name: "web", owner: "crexi" },
    { id: 2, name: "lander", owner: "GClunies" },
    { id: 3, name: "scratch", owner: null },
    { id: 4, name: "data", owner: "crexi" },
    { id: 5, name: "dotfiles", owner: "GClunies" },
  ],
  projects: [],
  issues: [issue(11, 1), issue(12, 1, landed), issue(21, 2), issue(41, 4, landed)],
  requests: [],
  agents: [],
  creates: [],
  undelivered: new Set(),
};
const open: View = { closed: new Set(), filter: "", done: true };
const texts = (shown: Work, view: View = open) => itemsOf(shown, view).map((item) => itemText(item, undefined));
/** The lines of the list as the board draws them at the width, with each blank line as "". */
function screen(items: Item[], size: number): string[] {
  const columns = columnsOf(items, new Map(), new Map(), size);
  return spaced(items).map((item) => (item === undefined ? "" : text(itemLine(item, new Map(), new Map(), columns, now, size, false))));
}

test("each Repo shows under the line of its owner, the owners by name with No owner last and the Repos by name, and each owner line counts its Repos and their Issues", () => {
  expect(texts(work)).toEqual([
    "crexi · 2 Repos · 3 Issues",
    "data · 1 Issue",
    "  No Project · 1/1 done",
    "    #41 Step 41 · landed · QA passed on prod",
    "web · 2 Issues",
    "  No Project · 1/2 done",
    "    #11 Step 11 · ready · no agent yet",
    "    #12 Step 12 · landed · QA passed on prod",
    "GClunies · 2 Repos · 1 Issue",
    "dotfiles · 0 Issues",
    "lander · 1 Issue",
    "  No Project · 0/1 done",
    "    #21 Step 21 · ready · no agent yet",
    "No owner · 1 Repo · 0 Issues",
    "scratch · 0 Issues",
  ]);
  // One owner with one Repo still has its owner line.
  expect(texts({ ...work, repos: [{ id: 2, name: "lander", owner: "GClunies" }] })).toEqual(["GClunies · 1 Repo · 1 Issue", "lander · 1 Issue", "  No Project · 0/1 done", "    #21 Step 21 · ready · no agent yet"]);
});

test("an owner line centers its name and counts between two rules that reach both edges, the right rule a cell longer when the cells are odd, No owner is muted, a Repo line has no rule, and a blank line comes only before an owner and before a Repo under a line of another Repo", () => {
  const closed: View = { ...open, closed: new Set(["owner:crexi"]) };
  const items = itemsOf(work, closed);
  const rules = (left: number, middle: string, right: number) => `   ${"─".repeat(left)} ${middle} ${"─".repeat(right)}`;
  expect(screen(items, 72)).toEqual([
    rules(19, "crexi  2 Repos · 3 Issues …", 20),
    "",
    rules(19, "GClunies  2 Repos · 1 Issue", 20),
    "   dotfiles  0 Issues",
    "   lander  1 Issue",
    "     No Project  ━━━━━━━━━━  0/1 done",
    "       #21  Step 21                                        ○ ready  now",
    "",
    rules(19, "No owner  1 Repo · 0 Issues", 20),
    "   scratch  0 Issues",
  ]);
  const line = (owner: string | null, size = 72, selected = false) => {
    const item = items.find((shown) => shown.kind === "owner" && shown.owner === owner);
    if (item === undefined) throw new Error(`The list has no line of the owner ${owner}.`);
    return itemLine(item, new Map(), new Map(), columnsOf(items, new Map(), new Map(), size), now, size, selected);
  };
  expect(line("GClunies").parts.slice(3)).toEqual([
    { text: "─".repeat(19), color: "line" },
    { text: " " },
    { text: "GClunies", bold: true, color: "accent" },
    { text: "  2 Repos · 1 Issue", color: "muted" },
    { text: " " },
    { text: "─".repeat(20), color: "line" },
    { text: " " },
  ]);
  expect(line("crexi").parts.slice(5, 8)).toEqual([{ text: "crexi", bold: true, color: "accent" }, { text: "  2 Repos · 3 Issues", color: "muted" }, { text: " …", color: "faint" }]);
  expect(line(null).parts[5]).toEqual({ text: "No owner", bold: true, color: "muted" });
  // With an even count of cells for the rules, the two rules are the same length.
  expect(text(line("GClunies", 73))).toBe(rules(20, "GClunies  2 Repos · 1 Issue", 20));
  // The marker of the selected owner line takes the left edge, and the rules and the text stay where they are.
  const selected = text(line("GClunies", 72, true));
  expect([...selected][1]).toBe("›");
  expect(selected.slice(3)).toBe(text(line("GClunies")).slice(3));
  // Under an open owner, a Repo after the Issue line of another Repo gets a blank line.
  expect(screen(itemsOf(work, open), 72).slice(0, 6)).toEqual([
    rules(20, "crexi  2 Repos · 3 Issues", 21),
    "   data  1 Issue",
    "     No Project  ━━━━━━━━━━  1/1 done",
    "       #41  Step 41                                       ✓ landed  now",
    "",
    "   web  2 Issues",
  ]);
});

test("one owner written in two cases is one owner line, spelled as its first Repo by name writes it, and one key closes all its Repos", () => {
  const cased: Work = { ...work, repos: [{ id: 2, name: "lander", owner: "GClunies" }, { id: 5, name: "dotfiles", owner: "gclunies" }] };
  expect(texts(cased)).toEqual(["gclunies · 2 Repos · 1 Issue", "dotfiles · 0 Issues", "lander · 1 Issue", "  No Project · 0/1 done", "    #21 Step 21 · ready · no agent yet"]);
  expect(texts(cased, { ...open, closed: new Set(["owner:gclunies"]) })).toEqual(["gclunies · 2 Repos · 1 Issue"]);
});

test("on a narrow board an owner line cuts its name first, so it keeps its counts, the mark of a closed owner, and a rule of two cells on each side", () => {
  const long: Work = { ...work, repos: [{ id: 1, name: "web", owner: "a-long-owner-name-of-thirty-chars" }] };
  const items = itemsOf(long, { ...open, closed: new Set(["owner:a-long-owner-name-of-thirty-chars"]) });
  const [owner] = screen(items, 40);
  expect(owner).toBe("   ── a-long-o…  1 Repo · 2 Issues … ──");
});

test("a closed owner shows only its line, and each of its Repos keeps its own closed or open state when the owner opens again", () => {
  const both: View = { ...open, closed: new Set(["owner:crexi", "repo:4"]) };
  expect(texts(work, both).slice(0, 2)).toEqual(["crexi · 2 Repos · 3 Issues", "GClunies · 2 Repos · 1 Issue"]);
  expect(texts(work, { ...open, closed: new Set(["repo:4"]) }).slice(0, 3)).toEqual(["crexi · 2 Repos · 3 Issues", "data · 1 Issue", "web · 2 Issues"]);
  const lines = itemsOf(work, both);
  expect(lines.flatMap((item) => (item.kind === "owner" ? [item.open] : []))).toEqual([false, true, true]);
  expect(texts(work, { ...open, closed: new Set(["no-owner"]) }).at(-1)).toBe("No owner · 1 Repo · 0 Issues");
});

test("the filter hides each owner with no match, opens each owner with a match, and the owner and the Repo count only the Issues that match", () => {
  expect(texts(work, { closed: new Set(["owner:crexi", "owner:gclunies"]), filter: "step 1", done: true })).toEqual([
    "crexi · 2 Repos · 2 Issues",
    "web · 2 Issues",
    "  No Project · 1/2 done",
    "    #11 Step 11 · ready · no agent yet",
    "    #12 Step 12 · landed · QA passed on prod",
  ]);
  expect(texts(work, { closed: new Set(), filter: "step 12", done: false })).toEqual(["crexi · 2 Repos · 1 Issue", "web · 1 Issue", "  No Project · 1/2 done", "    #12 Step 12 · landed · QA passed on prod"]);
});

test("with done hidden, an owner line counts the shown Issues of all its Repos, also while the owner or a Repo is closed", () => {
  const hidden: View = { ...open, done: false };
  expect(texts(work, hidden).slice(0, 5)).toEqual(["crexi · 2 Repos · 1 Issue", "data · 0 Issues", "web · 1 Issue", "  No Project · 1/2 done", "    #11 Step 11 · ready · no agent yet"]);
  expect(texts(work, { ...hidden, closed: new Set(["owner:crexi"]) })[0]).toBe("crexi · 2 Repos · 1 Issue");
  expect(texts(work, { ...hidden, closed: new Set(["repo:1"]) }).slice(0, 3)).toEqual(["crexi · 2 Repos · 1 Issue", "data · 0 Issues", "web · 1 Issue"]);
  const owner = itemsOf(work, hidden).find((item) => item.kind === "owner" && item.owner === "crexi");
  if (owner === undefined) throw new Error("The list has no line of the owner crexi.");
  expect(previewLines(owner, work, new Map(), 80).map(text)).toEqual(["   crexi", "   2 Repos · 3 Issues · 2 done", ""]);
});

test("a Repo whose only Issue is done shows 0 Issues with done hidden, and its preview counts all its Issues", () => {
  const only: Work = { ...work, repos: [{ id: 4, name: "data", owner: "crexi" }], issues: [issue(41, 4, landed)] };
  const items = itemsOf(only, { ...open, done: false });
  expect(items.map((item) => itemText(item, undefined))).toEqual(["crexi · 1 Repo · 0 Issues", "data · 0 Issues"]);
  const repo = items.find((item) => item.kind === "repo");
  if (repo === undefined) throw new Error("The list has no line of the Repo.");
  expect(previewLines(repo, only, new Map(), 80).map(text)).toEqual(["   data", "   1 Issue · 1 done", ""]);
});

test("the preview of an owner line shows the owner, then the counts of its Repos, of their Issues, and of the done Issues", () => {
  const items = itemsOf(work, open);
  const preview = (owner: string | null) => {
    const item = items.find((shown) => shown.kind === "owner" && shown.owner === owner);
    if (item === undefined) throw new Error(`The list has no line of the owner ${owner}.`);
    return previewLines(item, work, new Map(), 80).map(text);
  };
  expect(preview("crexi")).toEqual(["   crexi", "   2 Repos · 3 Issues · 2 done", ""]);
  expect(preview(null)).toEqual(["   No owner", "   1 Repo · 0 Issues · 0 done", ""]);
});
