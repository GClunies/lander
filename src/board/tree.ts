import type { IssueWork, Work } from "../core/work.ts";

/** One line of the list: a Repo, a Project group under its Repo, or an Issue. */
export type Item =
  | { kind: "repo"; id: string; name: string; count: number; open: boolean }
  | { kind: "project"; id: string; projectId: number | null; title: string; landed: number; total: number; open: boolean }
  | { kind: "issue"; id: string; issue: IssueWork };

/** The choices of the user that change which lines show. `closed` holds the IDs of the closed groups. */
export type View = { closed: ReadonlySet<string>; filter: string; landed: boolean };

/** The ID of the Project group of an Issue under its Repo. */
export function groupOf(issue: Pick<IssueWork, "repo_id" | "project_id">): string {
  return `project:${issue.repo_id}:${issue.project_id ?? "none"}`;
}

export function byKey(a: IssueWork, b: IssueWork): number {
  return a.key.localeCompare(b.key, "en", { numeric: true });
}

/** The lines of the list: each Repo, then each of its Projects, then the Issues of that Project. A filter opens each group with a match. */
export function itemsOf(work: Work, view: View): Item[] {
  const filter = view.filter.toLowerCase();
  const matches = (issue: IssueWork) => `${issue.key} ${issue.title}`.toLowerCase().includes(filter);
  const shows = (issue: IssueWork) => matches(issue) && (view.landed || filter !== "" || issue.stage.kind !== "landed");
  const isOpen = (id: string) => filter !== "" || !view.closed.has(id);
  const titles = new Map(work.projects.map((project) => [project.id, project.title]));
  const titleOf = (projectId: number | null) => (projectId === null ? "No Project" : (titles.get(projectId) ?? ""));
  return work.repos
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .flatMap((repo): Item[] => {
      const issues = work.issues.filter((issue) => issue.repo_id === repo.id).toSorted(byKey);
      if (filter !== "" && !issues.some(matches)) return [];
      const id = `repo:${repo.id}`;
      const line: Item = { kind: "repo", id, name: repo.name, count: issues.length, open: isOpen(id) };
      if (!line.open) return [line];
      const projectIds = [...new Set(issues.map((issue) => issue.project_id))].toSorted(
        (a, b) => Number(a === null) - Number(b === null) || titleOf(a).localeCompare(titleOf(b)),
      );
      return [
        line,
        ...projectIds.flatMap((projectId): Item[] => {
          const group = issues.filter((issue) => issue.project_id === projectId);
          const shown = group.filter(shows);
          if (shown.length === 0) return [];
          const groupId = groupOf({ repo_id: repo.id, project_id: projectId });
          const landed = group.filter((issue) => issue.stage.kind === "landed").length;
          const head: Item = { kind: "project", id: groupId, projectId, title: titleOf(projectId), landed, total: group.length, open: isOpen(groupId) };
          if (!head.open) return [head];
          return [head, ...shown.map((issue): Item => ({ kind: "issue", id: `issue:${issue.id}`, issue }))];
        }),
      ];
    });
}
