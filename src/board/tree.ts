import type { AgentRow } from "../core/agent.ts";
import type { Candidate, ReviewQueue } from "../core/review-queue.ts";
import { isFinal } from "../core/stage.ts";
import type { CreateWrite } from "../core/sync/write.ts";
import type { Phase } from "../core/sync/values.ts";
import type { ClosedIssue, IssueWork, RequestWork, Work } from "../core/work.ts";
import type { Target } from "../telemetry/agent.ts";

/**
 * One line of the list: the review queue, a review by hand, an owner with the counts of its Repos and of their Issues, a Repo, a pending
 * create of an Issue in the Repo, a Project group under its Repo, an Issue, or a request. An owner line names no Repo. On each other line,
 * `repo` is the name of the Repo of the line, or of the PR of a review line. An owner and a Repo count the Issues that show under them as
 * `count`, and all their Issues as `total`. A Project also counts as `done` its Issues in a final stage, for `lander status`.
 */
export type Item =
  | { kind: "owner"; id: string; owner: string | null; repos: number; count: number; total: number; closed: number; open: boolean }
  | ({ repo: string } & (
      | { kind: "review"; id: string; count: number; pr: Candidate; agent: AgentRow | undefined }
      | { kind: "hand"; id: string; pr: Candidate; agent: AgentRow }
      | { kind: "repo"; id: string; count: number; total: number; closed: number; open: boolean }
      | { kind: "create"; id: string; write: CreateWrite }
      | { kind: "project"; id: string; projectId: number | null; title: string; done: number; closed: number; total: number; open: boolean }
      | { kind: "issue"; id: string; issue: BoardIssue }
      | { kind: "request"; id: string; request: RequestWork }
    ));

/** An Issue of the list. */
type BoardIssue = IssueWork | ClosedIssue;

/** The choices of the user that change which lines show. `folded` holds the IDs of the closed groups, and `closed` shows the closed Issues and the done requests. */
export type View = { folded: ReadonlySet<string>; filter: string; closed: boolean };

/**
 * The line of the review queue, with the count of its PRs and its first PR with the review agent of that PR, and under it the line of
 * each review by hand that runs. A queue with no PR shows no line, and a filter shows no review line.
 */
export function reviewItems(queue: ReviewQueue, view: View): Item[] {
  if (view.filter !== "") return [];
  const [pr] = queue.pullRequests;
  const line: Item[] = pr === undefined ? [] : [{ kind: "review", id: "review", repo: pr.repo, count: queue.pullRequests.length, pr, agent: queue.agent }];
  return [...line, ...queue.byHand.map(({ pr, agent }): Item => ({ kind: "hand", id: `hand:${agent.id}`, repo: pr.repo, pr, agent }))];
}

/** The ID of the Project group of an Issue under its Repo. */
export function groupOf(issue: Pick<IssueWork, "repo_id" | "project_id">): string {
  return `project:${issue.repo_id}:${issue.project_id ?? "none"}`;
}

/** The agent whose status the line shows: a review agent, or the agent of the Issue or of the request. */
export function agentIdOf(item: Item): number | null {
  switch (item.kind) {
    case "review":
    case "hand":
      return item.agent?.id ?? null;
    case "owner":
    case "repo":
    case "create":
    case "project":
      return null;
    case "issue":
      return item.issue.agent_id;
    case "request":
      return item.request.agent_id;
  }
}

/** An Issue, or a Project in the Repo of its line, because each Repo has its own line of the Project. */
export type Opened = { kind: "issue"; id: number } | { kind: "project"; id: number; repo: string };

/** The Issue or Project of the line, which `enter` opens and `shift+enter` starts, or undefined for another line and for the line of No Project. */
export function openedOf(item: Item | undefined): Opened | undefined {
  if (item?.kind === "issue") return { kind: "issue", id: item.issue.id };
  return item?.kind === "project" && item.projectId !== null ? { kind: "project", id: item.projectId, repo: item.repo } : undefined;
}

/** What `shift+enter` starts for the Issue with no agent or the Project, with the ID of its line, which keys its start, and its name for the notice. */
export function startOf(work: Work, opened: Opened): { id: string; name: string; target: Target } | undefined {
  if (opened.kind === "issue") {
    const issue = work.issues.find(({ id }) => id === opened.id);
    return issue === undefined || issue.agent_id !== null ? undefined : { id: `issue:${issue.id}`, name: issue.key, target: { kind: "issue", reference: issue.url } };
  }
  const project = work.projects.find(({ id }) => id === opened.id);
  const repo = work.repos.find(({ name }) => name === opened.repo);
  if (project === undefined || repo === undefined) return undefined;
  return { id: groupOf({ repo_id: repo.id, project_id: project.id }), name: project.title, target: { kind: "project", reference: project.url, repo: repo.name } };
}

/** The work of a line of an Issue or of a request. A request has no Issue ID, no phase, no status, no assignee, no label, no blocker, and no write, and its text is its title. */
export type Row = Pick<BoardIssue, "key" | "title" | "phase" | "status" | "short_status" | "estimate" | "assignees" | "labels" | "blockers" | "stage" | "older_open" | "agent_id" | "changed_at" | "write_pending">;

export function requestRow(request: RequestWork): Row {
  return { ...request, key: "", title: request.request, phase: null, status: null, short_status: null, estimate: null, assignees: [], labels: [], blockers: [], write_pending: false };
}

/** What the board says for the status of a line: the name of the status, `No status` for a GitHub Issue with none, or nothing for a request and for an Issue that Lander has not read yet. */
export function statusWord({ phase, status }: Pick<Row, "phase" | "status">): string {
  return status ?? (phase === null ? "" : "No status");
}

/** The name of an owner, or `No owner` for the Repos with no GitHub repository. */
export function ownerName(owner: string | null): string {
  return owner ?? "No owner";
}

/** The title of the Project of an Issue, or `No Project`. */
export function projectTitle(work: Work, projectId: number | null): string {
  return projectId === null ? "No Project" : (work.projects.find((project) => project.id === projectId)?.title ?? "");
}

export function byKey(a: BoardIssue, b: BoardIssue): number {
  return a.key.localeCompare(b.key, "en", { numeric: true });
}

/** The phases in the order of the Issues of a Project: the furthest open phase first, and the closed phases last. */
const phaseOrder: readonly (Phase | null)[] = ["started", "planned", "backlog", "triage", null, "completed", "cancelled", "duplicate"];

/** The order of the Issues of a Project: by phase, then the furthest status first, then by key. */
function byPhase(a: BoardIssue, b: BoardIssue): number {
  return phaseOrder.indexOf(a.phase) - phaseOrder.indexOf(b.phase) || (b.status_position ?? -Infinity) - (a.status_position ?? -Infinity) || byKey(a, b);
}

/**
 * The lines of the list: each owner by name with `No owner` last, then each of its Repos by name, then each create of an Issue in the
 * Repo that links to no Issue yet, then each Project of the Repo, then the Issues of that Project by phase, status, and key. The requests
 * are last in `No Project`. A filter matches the ID, the title, the status, its short name, and the phase of an Issue, the title of its
 * Project, the text of a request, and the title of a create, in any case. So a match on a Project shows all its Issues, and `No Project`
 * is no title to match. It shows only the owners and the Repos with a match, and opens each group with a match. A closed Issue, or a
 * request in a final stage, whose agent does not run shows only with `closed` or with a filter, so a line stays while its agent asks to
 * end. The owner and the Repo count the Issues that show under them, also while their group is closed. The owner, the Repo, and the
 * Project count all their Issues as the total, and those that are closed in their Tracker.
 */
export function itemsOf(work: Work, view: View): Item[] {
  const filter = view.filter.toLowerCase();
  const all: BoardIssue[] = [...work.issues, ...work.closed];
  const textsOf = (row: BoardIssue | RequestWork) =>
    "key" in row ? [`${row.key} ${row.title}`, statusWord(row), row.short_status ?? "", row.phase ?? "", row.project_id === null ? "" : projectTitle(work, row.project_id)] : [row.request];
  const matches = (row: BoardIssue | RequestWork) => textsOf(row).some((text) => text.toLowerCase().includes(filter));
  const runs = (row: BoardIssue | RequestWork) => work.agents.some(({ id }) => id === row.agent_id);
  const ended = (row: BoardIssue | RequestWork) => ("key" in row ? row.state === "closed" : isFinal(row.stage));
  const shows = (row: BoardIssue | RequestWork) => matches(row) && (view.closed || filter !== "" || !ended(row) || runs(row));
  const isOpen = (id: string) => filter !== "" || !view.folded.has(id);
  const totals = (group: BoardIssue[]) => ({ total: group.length, closed: group.filter(ended).length });
  const counts = (group: BoardIssue[]) => ({ count: group.filter(shows).length, ...totals(group) });
  /** The lines of the Repo, or none when a filter has no match in it. */
  const repoLines = (repo: Work["repos"][number]): Item[] => {
    const issues = all.filter((issue) => issue.repo_id === repo.id).toSorted(byPhase);
    const requests = work.requests.filter((request) => request.repo_id === repo.id);
    const creates = work.creates.filter((write) => write.repo_id === repo.id && write.value.title.toLowerCase().includes(filter));
    if (filter !== "" && !issues.some(matches) && !requests.some(matches) && creates.length === 0) return [];
    const id = `repo:${repo.id}`;
    const line: Item = { kind: "repo", id, repo: repo.name, ...counts(issues), open: isOpen(id) };
    if (!line.open) return [line];
    const projectIds = [...new Set([...issues.map((issue) => issue.project_id), ...requests.map(() => null)])].toSorted(
      (a, b) => Number(a === null) - Number(b === null) || projectTitle(work, a).localeCompare(projectTitle(work, b)),
    );
    return [
      line,
      ...creates.map((write): Item => ({ kind: "create", id: `create:${write.id}`, repo: repo.name, write })),
      ...projectIds.flatMap((projectId): Item[] => {
        const group = issues.filter((issue) => issue.project_id === projectId);
        const shown = group.filter(shows);
        const extra = projectId === null ? requests.filter(shows) : [];
        if (shown.length + extra.length === 0) return [];
        const groupId = groupOf({ repo_id: repo.id, project_id: projectId });
        const head: Item = { kind: "project", id: groupId, projectId, repo: repo.name, title: projectTitle(work, projectId), done: group.filter(({ stage }) => stage !== null && isFinal(stage)).length, ...totals(group), open: isOpen(groupId) };
        if (!head.open) return [head];
        return [
          head,
          ...shown.map((issue): Item => ({ kind: "issue", id: `issue:${issue.id}`, repo: repo.name, issue })),
          ...extra.map((request): Item => ({ kind: "request", id: `request:${request.id}`, repo: repo.name, request })),
        ];
      }),
    ];
  };
  // GitHub owners have no case, so one owner written in two cases is one owner, spelled as its first Repo by name writes it.
  const sameOwner = (a: string | null, b: string | null) => a?.toLowerCase() === b?.toLowerCase();
  const repos = work.repos.toSorted((a, b) => a.name.localeCompare(b.name));
  const owners = repos
    .flatMap((repo, at) => (repos.findIndex((first) => sameOwner(first.owner, repo.owner)) === at ? [repo.owner] : []))
    .toSorted((a, b) => Number(a === null) - Number(b === null) || ownerName(a).localeCompare(ownerName(b)));
  return owners.flatMap((owner): Item[] => {
    const owned = repos.filter((repo) => sameOwner(repo.owner, owner));
    const issues = all.filter((issue) => owned.some(({ id }) => id === issue.repo_id));
    // The ID of `No owner` has no `owner:` prefix, so it is never the ID of a GitHub owner.
    const id = owner === null ? "no-owner" : `owner:${owner.toLowerCase()}`;
    const line: Item = { kind: "owner", id, owner, repos: owned.length, ...counts(issues), open: isOpen(id) };
    if (!line.open) return [line];
    const lines = owned.flatMap(repoLines);
    return filter !== "" && lines.length === 0 ? [] : [line, ...lines];
  });
}