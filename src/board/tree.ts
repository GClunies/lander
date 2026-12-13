import type { MissionRow } from "../core/mission.ts";
import type { Candidate, ReviewQueue } from "../core/review-queue.ts";
import { isFinal, type Stage } from "../core/stage.ts";
import type { IssueWork, RequestWork, Work } from "../core/work.ts";

/**
 * One line of the list: the review queue, a review by hand, a Repo, a Project group under its Repo with the plan mission that runs for it
 * there, an Issue, or a payload with no Issue. `repo` is the name of the Repo of the line, or of the PR of a review line.
 */
export type Item = { repo: string } & (
  | { kind: "review"; id: string; count: number; pr: Candidate; mission: MissionRow | undefined }
  | { kind: "hand"; id: string; pr: Candidate; mission: MissionRow }
  | { kind: "repo"; id: string; count: number; done: number; open: boolean }
  | { kind: "project"; id: string; projectId: number | null; title: string; done: number; total: number; plan: number | null; open: boolean }
  | { kind: "issue"; id: string; issue: IssueWork }
  | { kind: "request"; id: string; request: RequestWork }
);

/** The choices of the user that change which lines show. `closed` holds the IDs of the closed groups, and `done` shows the done lines. */
export type View = { closed: ReadonlySet<string>; filter: string; done: boolean };

/**
 * The line of the review queue, with the count of its PRs and its first PR with the review mission of that PR, and under it the line of
 * each review by hand that runs. A queue with no PR shows no line, and a filter shows no review line.
 */
export function reviewItems(queue: ReviewQueue, view: View): Item[] {
  if (view.filter !== "") return [];
  const [pr] = queue.pullRequests;
  const line: Item[] = pr === undefined ? [] : [{ kind: "review", id: "review", repo: pr.repo, count: queue.pullRequests.length, pr, mission: queue.mission }];
  return [...line, ...queue.byHand.map(({ pr, mission }): Item => ({ kind: "hand", id: `hand:${mission.id}`, repo: pr.repo, pr, mission }))];
}

/** The ID of the Project group of an Issue under its Repo. */
export function groupOf(issue: Pick<IssueWork, "repo_id" | "project_id">): string {
  return `project:${issue.repo_id}:${issue.project_id ?? "none"}`;
}

/** The mission whose status an Issue shows: the mission that executes it, or else its plan mission. */
export function issueMissionId(issue: Pick<IssueWork, "mission_id" | "plan_id">): number | null {
  return issue.mission_id ?? issue.plan_id;
}

/** The mission whose status the line shows: a review mission, the mission of the Issue or of the request, or the plan mission of the Issue or of the Project. */
export function missionIdOf(item: Item): number | null {
  switch (item.kind) {
    case "review":
    case "hand":
      return item.mission?.id ?? null;
    case "repo":
      return null;
    case "project":
      return item.plan;
    case "issue":
      return issueMissionId(item.issue);
    case "request":
      return item.request.mission_id;
  }
}

/** The work of a line of an Issue or of a payload with no Issue. A payload with no Issue has no ID, and its request is its title. */
export type Row = { key: string; title: string; stage: Stage; changed_at: number | null };

export function requestRow(request: RequestWork): Row {
  return { ...request, key: "", title: request.request };
}

/** The title of the Project of an Issue, or `No Project`. */
export function projectTitle(work: Work, projectId: number | null): string {
  return projectId === null ? "No Project" : (work.projects.find((project) => project.id === projectId)?.title ?? "");
}

export function byKey(a: IssueWork, b: IssueWork): number {
  return a.key.localeCompare(b.key, "en", { numeric: true });
}

/**
 * The lines of the list: each Repo, then each of its Projects, then the Issues of that Project. The payloads with no Issue are last in
 * `No Project`. A filter opens each group with a match. A line in a final stage is done, and it shows only with `done` or with a filter.
 * The Repo and the Project count their done Issues.
 */
export function itemsOf(work: Work, view: View): Item[] {
  const filter = view.filter.toLowerCase();
  const textOf = (row: IssueWork | RequestWork) => ("key" in row ? `${row.key} ${row.title}` : row.request);
  const matches = (row: IssueWork | RequestWork) => textOf(row).toLowerCase().includes(filter);
  const shows = (row: IssueWork | RequestWork) => matches(row) && (view.done || filter !== "" || !isFinal(row.stage));
  const isOpen = (id: string) => filter !== "" || !view.closed.has(id);
  return work.repos
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .flatMap((repo): Item[] => {
      const issues = work.issues.filter((issue) => issue.repo_id === repo.id).toSorted(byKey);
      const requests = work.requests.filter((request) => request.repo_id === repo.id);
      if (filter !== "" && !issues.some(matches) && !requests.some(matches)) return [];
      const id = `repo:${repo.id}`;
      const done = (group: IssueWork[]) => group.filter((issue) => isFinal(issue.stage)).length;
      const line: Item = { kind: "repo", id, repo: repo.name, count: issues.length, done: done(issues), open: isOpen(id) };
      if (!line.open) return [line];
      const projectIds = [...new Set([...issues.map((issue) => issue.project_id), ...requests.map(() => null)])].toSorted(
        (a, b) => Number(a === null) - Number(b === null) || projectTitle(work, a).localeCompare(projectTitle(work, b)),
      );
      return [
        line,
        ...projectIds.flatMap((projectId): Item[] => {
          const group = issues.filter((issue) => issue.project_id === projectId);
          const shown = group.filter(shows);
          const extra = projectId === null ? requests.filter(shows) : [];
          if (shown.length + extra.length === 0) return [];
          const groupId = groupOf({ repo_id: repo.id, project_id: projectId });
          const plan = projectId === null ? null : (work.plans.find((row) => row.project_id === projectId && row.repo_id === repo.id)?.mission_id ?? null);
          const head: Item = { kind: "project", id: groupId, projectId, repo: repo.name, title: projectTitle(work, projectId), done: done(group), total: group.length, plan, open: isOpen(groupId) };
          if (!head.open) return [head];
          return [
            head,
            ...shown.map((issue): Item => ({ kind: "issue", id: `issue:${issue.id}`, repo: repo.name, issue })),
            ...extra.map((request): Item => ({ kind: "request", id: `request:${request.id}`, repo: repo.name, request })),
          ];
        }),
      ];
    });
}