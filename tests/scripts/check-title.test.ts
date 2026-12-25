import { expect, test } from "bun:test";

const script = `${import.meta.dir}/../../scripts/check-title.ts`;

function check(title: string): number | null {
  return Bun.spawnSync([process.execPath, script, title]).exitCode;
}

test.each([
  "feat(board): draw the empty board",
  "fix(core-model): keep the stage pure",
  "ci(checks): run on macOS",
  "feat(config)!: rename the gates table",
])("accepts %p", (title) => {
  expect(check(title)).toBe(0);
});

test.each([
  "Scaffold the repo",
  "feat: draw the board",
  "feat!(board): draw the board",
  "feat(board)! draw the board",
  "feat(board)!!: draw the board",
  "Feat(board): draw the board",
  "feat(Board): draw the board",
  "feat(board):draw the board",
  "feat(board): ",
  "wip(board): draw the board",
  "",
])("rejects %p", (title) => {
  expect(check(title)).toBe(1);
});
