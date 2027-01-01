import { expect, test } from "bun:test";
import type { Line } from "../../src/board/lines.ts";
import { issueSections, keyLines, type Section, textsLines, workLines } from "../../src/board/pane/panes.ts";
import type { Stage } from "../../src/core/stage.ts";
import type { IssueWork, Work } from "../../src/core/work.ts";

const now = 1_000_000_000;
const text = (lines: Line[]) => lines.map((line) => line.parts.map((part) => part.text).join("").trimEnd());
/** The text of each row of the sections of the detail pane, with no Markdown section. */
const paneRows = (sections: Section[]) => text(sections.flatMap((section) => (section.kind === "lines" ? section.lines : [])));

function issue(id: number, title: string, stage: Stage): IssueWork {
  return { id, repo_id: 1, project_id: null, key: `#${id}`, title, url: `https://github.com/acme/data/issues/${id}`, stage, older_open: false, merge: null, changed_at: now, agent_id: null, write_pending: false, status: null };
}

const work: Work = {
  repos: [{ id: 1, name: "data", owner: "acme" }],
  projects: [],
  issues: [issue(1, "Add invoice export", { kind: "ready", reason: "no agent yet" })],
  requests: [],
  agents: [],
  creates: [],
  undelivered: new Set(),
};
const needsYou = new Map([["issue:1", { kind: "needs_you", reason: "permission" } as const]]);
const long: Work = {
  ...work,
  projects: [{ id: 3, title: "Move every invoice of the old billing system to the new ledger", url: "https://github.com/orgs/acme/projects/3" }],
  issues: [
    {
      ...issue(1, "Add invoice export", { kind: "ci", failed: true, reason: "check `test` failed, check `lint` failed, check `build` failed, check `e2e` waits" }),
      project_id: 3,
      agent_id: 7,
    },
  ],
};

test("the detail pane of a ready Issue shows its stage and then its agent with no reason row, because its one reason repeats the agent row, and the pane of each other stage keeps its whole reason row", () => {
  const head = (stage: Stage) => text(workLines(issue(1, "Add invoice export", stage), work, { pullRequests: [], signals: [], end: undefined }, undefined, now, 60)).slice(4, 7);
  expect(head({ kind: "ready", reason: "no agent yet" })).toEqual([" stage    ○ ready", " agent    no agent", " PRs      none"]);
  expect(head({ kind: "blocked", blockers: ["#7"], reason: "blocked by #7" })).toEqual([" stage    ○ blocked", " reason   blocked by #7", " agent    no agent"]);
  expect(head({ kind: "started", reason: "the agent has opened no PR" })[1]).toBe(" reason   the agent has opened no PR");
  expect(head({ kind: "landed", reason: "QA passed on prod" })[1]).toBe(" reason   QA passed on prod");
});

test("the detail pane wraps a long reason under its value, and the help wraps a long action under its column", () => {
  const [first] = long.issues;
  if (first === undefined) throw new Error("The work has no Issue.");
  const detail = text(workLines(first, long, { pullRequests: [], signals: [], end: undefined }, needsYou.get("issue:1"), now, 60));
  expect(detail.slice(0, 8)).toEqual([
    "",
    " #1 · data",
    " https://github.com/acme/data/issues/1",
    "",
    " stage    ◑ CI failed",
    " reason   check `test` failed, check `lint` failed, check",
    "          `build` failed, check `e2e` waits",
    " agent    ! needs you · permission",
  ]);
  expect(text(keyLines([{ label: "⇧enter", does: "start an agent for the selected Issue or Project, or the review of the PR of the review queue" }], 60))).toEqual([
    " Keys",
    "   ⇧enter  start an agent for the selected Issue or Project,",
    "           or the review of the PR of the review queue",
  ]);
});

test("the detail pane gives the body of an Issue as Markdown under its heading, with each control character but a newline and a tab as a space, and an empty body as none", () => {
  const sections = issueSections([], [], [], [], "## Plan\r\n- one \x1b[31mred\x07\n\tcode", now, 60);
  expect(sections.at(-1)).toEqual({ kind: "markdown", text: "## Plan\n- one  [31mred \n\tcode" });
  expect(paneRows(sections).at(-1)).toBe(" Body");
  const empty = issueSections([], [], [], [], "", now, 60);
  expect(empty.some((section) => section.kind === "markdown")).toBe(false);
  expect(paneRows(empty).slice(-2)).toEqual([" Body", "  none"]);
});

test("the detail pane of an Issue and the texts pane of its agent show the closing report of a done end with its age, and an end at the upgrade shows none", () => {
  const [first] = long.issues;
  if (first === undefined) throw new Error("The work has no Issue.");
  const report = "Done\nLanded: PR 12 merged, and QA passed on prod.\nLeft for you: nothing.";
  const end = { reason: "done", report, ended_at: now - 2 * 60_000, cleaned_at: now } as const;
  const block = (lines: string[]) => lines.slice(lines.indexOf(" Closing report"), lines.indexOf(" Closing report") + 5);
  const expected = [" Closing report", "  2m", "  Done", "  Landed: PR 12 merged, and QA passed on prod.", "  Left for you: nothing."];
  expect(block(text(workLines(first, long, { pullRequests: [], signals: [], end }, undefined, now, 60)))).toEqual(expected);
  expect(block(text(textsLines(7, end, [], now, 60)))).toEqual(expected);
  const upgrade = { reason: "upgrade", report: null, ended_at: now, cleaned_at: null } as const;
  expect(text(workLines(first, long, { pullRequests: [], signals: [], end: upgrade }, undefined, now, 60))).not.toContain(" Closing report");
});
