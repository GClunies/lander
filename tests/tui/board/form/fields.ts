import type { Database } from "bun:sqlite";
import { readWrites } from "../../../../src/core/sync/write.ts";
import { keys, type Shown, width } from "../scene.tsx";

/** The last line of the board while the detail pane of an Issue shows with no open field. */
export const paneKeys = keys("tab field  enter edit  j k wheel scroll  esc close  ? all keys  q quit");

/** The folded Lifecycle of an Issue that no agent has and that no Issue blocks, with its count of signals. */
export const readyLifecycle = (signals = "0 signals") => [
  `  ▸ Lifecycle${`2 of 10 steps · ${signals}`.padStart(width - 14)}`,
  "  · Agent › · PR › · CI › · Review › · Merged › · QA › · Done",
  `  ◔ Ready. Nothing blocks it.${"⇧enter start an agent".padStart(width - 30)}`,
];

/** A line of an open field, from the column of the values of the left or the right column of the fields. */
export const underLeft = (text: string) => `${" ".repeat(13)}${text}`;
export const underRight = (text: string) => `${" ".repeat(63)}${text}`;

/** The place of each field of a GitHub Issue in the order of tab. */
export const githubAt = { title: 0, status: 1, projects: 2, labels: 3, blockers: 4, assignees: 5, milestone: 6, lifecycle: 7 };

/** The newest write of the Issue. */
export function newest(db: Database, issue: number) {
  return readWrites(db, { issue }).at(-1);
}

/**
 * Opens the detail pane of the selected Issue again, so its title is selected, selects the field at its place with tab, opens it
 * with enter, does `then` in it, and waits for its write.
 */
export async function edit(shown: Shown, issue: number, field: number, then: () => Promise<void>) {
  const before = readWrites(shown.db, { issue }).length;
  shown.setup.mockInput.pressEscape();
  shown.setup.mockInput.pressEnter();
  for (let step = 0; step < field; step += 1) shown.setup.mockInput.pressTab();
  shown.setup.mockInput.pressEnter();
  await then();
  await shown.waitFor(() => readWrites(shown.db, { issue }).length > before);
  const write = newest(shown.db, issue);
  return write === undefined ? undefined : { field: write.field, kind: write.kind, value: write.value, outcome: write.outcome };
}
