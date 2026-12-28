import { expect, test } from "bun:test";
import type { Line } from "../../src/board/lines.ts";
import { issueSections, keyLines, type Section, textsLines } from "../../src/board/pane/panes.ts";
import type { AbsolutePath } from "../../src/core/config/user-file.ts";
import type { Stage } from "../../src/core/stage.ts";
import type { IssueWork, Work } from "../../src/core/work.ts";

const now = 1_000_000_000;
const text = (lines: Line[]) => lines.map((line) => line.parts.map((part) => part.text).join("").trimEnd());
/** The text of each row of the sections of the detail pane, with no Markdown section. */
const paneRows = (sections: Section[]) => text(sections.flatMap((section) => (section.kind === "lines" ? section.lines : [])));

function issue(id: number, title: string, stage: Stage): IssueWork {
  return { id, repo_id: 1, project_id: null, key: `#${id}`, title, body: "", url: `https://github.com/acme/data/issues/${id}`, stage, older_open: false, merge: null, changed_at: now, agent_id: null, write_pending: false };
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
  const head = (stage: Stage) => paneRows(issueSections(issue(1, "Add invoice export", stage), work, { pullRequests: [], signals: [], status: [], approach: null, end: undefined }, [], [], undefined, now, 60)).slice(4, 7);
  expect(head({ kind: "ready", reason: "no agent yet" })).toEqual([" stage    ○ ready", " agent    no agent", " PRs      none"]);
  expect(head({ kind: "blocked", blockers: ["#7"], reason: "blocked by #7" })).toEqual([" stage    ○ blocked", " reason   blocked by #7", " agent    no agent"]);
  expect(head({ kind: "started", reason: "the agent has opened no PR" })[1]).toBe(" reason   the agent has opened no PR");
  expect(head({ kind: "landed", reason: "QA passed on prod" })[1]).toBe(" reason   QA passed on prod");
});

test("the detail pane wraps a long reason under its value, shows the status in each Project, and the help wraps a long action under its column", () => {
  const [first] = long.issues;
  if (first === undefined) throw new Error("The work has no Issue.");
  const status = [
    { project: { id: "PVT_1", name: "Billing" }, option: { id: "o1", name: "In progress" } },
    { project: { id: "PVT_2", name: "Roadmap" }, option: null },
  ];
  const detail = paneRows(issueSections(first, long, { pullRequests: [], signals: [], status, approach: null, end: undefined }, [], [], needsYou.get("issue:1"), now, 60));
  expect(detail.slice(4, 10)).toEqual([
    " stage    ◑ CI failed",
    " reason   check `test` failed, check `lint` failed, check",
    "          `build` failed, check `e2e` waits",
    " status   Billing: In progress",
    "          Roadmap: no status",
    " agent    ! needs you · permission",
  ]);
  const linear = paneRows(issueSections(first, long, { pullRequests: [], signals: [], status: [{ project: null, option: { id: "s1", name: "In Review" } }], approach: null, end: undefined }, [], [], undefined, now, 60));
  expect(linear[7]).toBe(" status   In Review");
  expect(text(keyLines([{ label: "⇧enter", does: "start an agent for the selected Issue or Project, or the review of the PR of the review queue" }], 60))).toEqual([
    " Keys",
    "   ⇧enter  start an agent for the selected Issue or Project,",
    "           or the review of the PR of the review queue",
  ]);
});

test("the detail pane of an Issue whose agent runs shows the approach with its age and the key of the tab, or that none exists yet, and an Issue whose agent does not run shows only an approach that exists", () => {
  const [first] = long.issues;
  const [noAgent] = work.issues;
  if (first === undefined || noAgent === undefined) throw new Error("The work has no Issue.");
  const running: Work = { ...long, agents: [{ id: 7, repo: "data", harness: "claude", session: null, block: "block-7", folder: "/tmp/agent-7" as AbsolutePath, label: "#1 Add invoice export", tab_name: null }] };
  const empty = { pullRequests: [], signals: [], status: [], end: undefined };
  const approach = { posted_at: now - 5 * 60_000, body: "Retry only the failed batch,\nbecause a retry of the whole export sends each invoice two times." };
  const block = (pane: Work, given: typeof approach | null, size: number) => {
    const lines = paneRows(issueSections(first, pane, { ...empty, approach: given }, [], [], needsYou.get("issue:1"), now, size));
    return lines.includes(" Approach") ? lines.slice(lines.indexOf(" Approach"), lines.indexOf(" Signals")) : [];
  };
  expect(block(running, approach, 60)).toEqual([" Approach", "  5m  t answer in the tab of the agent", "  Retry only the failed batch,", "  because a retry of the whole export sends each invoice", "  two times.", ""]);
  expect(block(running, null, 60)).toEqual([" Approach", "  no account of the approach yet", "  t answer in the tab of the agent", ""]);
  // A narrow pane wraps the key with its action whole onto its own line.
  expect(block(running, approach, 38).slice(0, 3)).toEqual([" Approach", "  5m", "  t answer in the tab of the agent"]);
  // The agent of a landed Issue no longer runs: its approach stays, with no key, and with no approach the pane shows no block.
  expect(block(long, approach, 60)).toEqual([" Approach", "  5m", "  Retry only the failed batch,", "  because a retry of the whole export sends each invoice", "  two times.", ""]);
  expect(block(long, null, 60)).toEqual([]);
  expect(paneRows(issueSections(noAgent, work, { ...empty, approach: null, end: undefined }, [], [], undefined, now, 60))).not.toContain(" Approach");
});

test("the detail pane gives the body of an Issue as Markdown under its heading, with each control character but a newline and a tab as a space, and an empty body as none", () => {
  const [first] = work.issues;
  if (first === undefined) throw new Error("The work has no Issue.");
  const detail = { pullRequests: [], signals: [], status: [], approach: null, end: undefined };
  const sections = issueSections({ ...first, body: "## Plan\r\n- one \x1b[31mred\x07\n\tcode" }, work, detail, [], [], undefined, now, 60);
  expect(sections.at(-1)).toEqual({ kind: "markdown", text: "## Plan\n- one  [31mred \n\tcode" });
  expect(paneRows(sections).at(-1)).toBe(" Body");
  const empty = issueSections(first, work, detail, [], [], undefined, now, 60);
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
  expect(block(paneRows(issueSections(first, long, { pullRequests: [], signals: [], status: [], approach: null, end }, [], [], undefined, now, 60)))).toEqual(expected);
  expect(block(text(textsLines(7, end, [], now, 60)))).toEqual(expected);
  const upgrade = { reason: "upgrade", report: null, ended_at: now, cleaned_at: null } as const;
  expect(paneRows(issueSections(first, long, { pullRequests: [], signals: [], status: [], approach: null, end: upgrade }, [], [], undefined, now, 60))).not.toContain(" Closing report");
});
