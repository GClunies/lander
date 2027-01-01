import { expect, test } from "bun:test";
import { headerLines, type Upgrade } from "../../src/board/header/header.ts";
import type { Line } from "../../src/board/lines.ts";
import type { Work } from "../../src/core/work.ts";
import type { TelemetryState } from "../../src/telemetry/process/background.ts";

const now = 1_000_000_000;
const text = (lines: Line[]) => lines.map((line) => line.parts.map((part) => part.text).join("").trimEnd());

/** A board with no line. The notices of the header come after its first two lines, whatever the board shows. */
const work: Work = { repos: [], projects: [], issues: [], requests: [], agents: [], creates: [], closed: [], undelivered: new Set() };

const failing = {
  kind: "runs",
  failing: [
    { tracker: "linear", source: "PD", read: "options", problem: "Authentication required, not authenticated.", kind: "signIn", since: now - 12 * 60_000 },
    { tracker: "github", source: "GClunies/lander", read: "review queue", problem: "GitHub answered 401.", kind: "signIn", since: now - 3 * 60 * 60_000 },
    { tracker: "github", source: "acme/web", read: "PRs", problem: "the request failed: TypeError: Unable to connect. Is the computer able to access the url?", kind: "unavailable", since: now - 50_000 },
  ],
  rexFound: true,
  resumed: [],
  release: null,
} as const;

test("each read that keeps failing gives a notice in the color bad, with its source, what it reads, since when, and its whole problem in the width, until it reads again", () => {
  const telemetry = failing;
  const header = headerLines(work, telemetry, "/home", { at: now, now }, { width: 80, height: 24 });
  expect(text(header).slice(2)).toEqual([
    " Telemetry cannot read the options of the Linear team PD since 12m ago:",
    " Authentication required, not authenticated.",
    " Telemetry cannot read the review queue of the GitHub repository",
    " GClunies/lander since 3h ago: GitHub answered 401.",
    " Telemetry cannot read the PRs of the GitHub repository acme/web since just",
    " now: the request failed: TypeError: Unable to connect. Is the computer able to",
    " access the url?",
    "",
  ]);
  expect(header.slice(2, 9).map((shown) => shown.parts[1]?.color)).toEqual(Array(7).fill("bad"));
  expect(text(headerLines(work, { kind: "runs", failing: [], rexFound: true, resumed: [], release: null }, "/home", { at: now, now }, { width: 80, height: 24 })).slice(2)).toEqual([""]);
});

test("the notices of failing reads take at most a third of the rows, as whole notices, and a last line counts the notices left out", () => {
  const notices = (height: number) => text(headerLines(work, failing, "/home", { at: now, now }, { width: 80, height })).slice(2, -1);
  expect(notices(21)).toHaveLength(7);
  expect(notices(18)).toEqual([
    " Telemetry cannot read the options of the Linear team PD since 12m ago:",
    " Authentication required, not authenticated.",
    " Telemetry cannot read the review queue of the GitHub repository",
    " GClunies/lander since 3h ago: GitHub answered 401.",
    " and 1 more read keeps failing. Run lander doctor to see each one.",
  ]);
  expect(notices(12)).toEqual([
    " Telemetry cannot read the options of the Linear team PD since 12m ago:",
    " Authentication required, not authenticated.",
    " and 2 more reads keep failing. Run lander doctor to see each one.",
  ]);
  const header = headerLines(work, failing, "/home", { at: now, now }, { width: 80, height: 12 });
  expect(header[4]?.parts[1]?.color).toBe("bad");
});

test("a pane too short for one notice beside the summary line shows only the summary line", () => {
  const summary = (telemetry: TelemetryState, height: number) => text(headerLines(work, telemetry, "/home", { at: now, now }, { width: 80, height })).slice(2, -1);
  expect(summary(failing, 8)).toEqual([" 3 reads keep failing. Run lander doctor to see each one."]);
  expect(summary(failing, 1)).toEqual([" 3 reads keep failing. Run lander doctor to see each one."]);
  const one = { kind: "runs", failing: [failing.failing[2]], rexFound: true, resumed: [], release: null } as const;
  expect(summary(one, 6)).toEqual([" 1 read keeps failing. Run lander doctor to see each one."]);
  expect(summary(one, 9)).toHaveLength(3);
});

const noRex = " Telemetry cannot find rex, so it cannot start or resume agents.";

test("while telemetry runs and found no rex, the header shows that notice in the color bad first, before the reads that keep failing, and a telemetry that found rex shows none", () => {
  const header = (telemetry: TelemetryState, width = 80) => headerLines(work, telemetry, "/home", { at: now, now }, { width, height: 24 });
  const alone = header({ kind: "runs", failing: [], rexFound: false, resumed: [], release: null });
  expect(text(alone).slice(2)).toEqual([noRex, ""]);
  expect(alone[2]?.parts[1]?.color).toBe("bad");
  expect(text(header({ kind: "runs", failing: [], rexFound: false, resumed: [], release: null }, 40)).slice(2)).toEqual([" Telemetry cannot find rex, so it", " cannot start or resume agents.", ""]);
  const both = header({ ...failing, rexFound: false });
  expect(text(both).slice(2, -1)).toEqual([noRex, ...text(header(failing)).slice(2, -1)]);
  expect(both.slice(2, -1).map((shown) => shown.parts[1]?.color)).toEqual(Array(8).fill("bad"));
  expect(text(header({ kind: "runs", failing: [], rexFound: true, resumed: [], release: null })).slice(2)).toEqual([""]);
});

test("a newer release gives one line in the color accent after the notice of rex, with its version, its merged PRs, and the key u, wrapped to the width, and no release gives none", () => {
  const release = { version: "0.3.0", pullRequests: 4, binary: "https://example.invalid/b", checksum: "https://example.invalid/c" };
  const header = (telemetry: TelemetryState, width = 80) => headerLines(work, telemetry, "/home", { at: now, now }, { width, height: 24 });
  const offered = header({ kind: "runs", failing: [], rexFound: false, resumed: [], release });
  expect(text(offered).slice(2)).toEqual([noRex, " Lander 0.3.0 is out, with 4 merged PRs. Press u to upgrade.", ""]);
  expect(offered[3]?.parts[1]?.color).toBe("accent");
  expect(text(header({ kind: "runs", failing: [], rexFound: true, resumed: [], release: { ...release, pullRequests: 1 } }, 40)).slice(2)).toEqual([" Lander 0.3.0 is out, with 1 merged PR.", " Press u to upgrade.", ""]);
  expect(text(header({ kind: "runs", failing: [], rexFound: true, resumed: [], release: null })).slice(2)).toEqual([""]);
});

test("while u installs the release, its line says that Lander downloads it, and after a failure of that release it shows the failure on one line in the color bad", () => {
  const release = { version: "0.3.0", pullRequests: 4, binary: "https://example.invalid/b", checksum: "https://example.invalid/c" };
  const telemetry = { kind: "runs", failing: [], rexFound: true, resumed: [], release } as const;
  const header = (upgrade: Upgrade, width = 80) => headerLines(work, telemetry, "/home", { at: now, now }, { width, height: 24 }, upgrade);
  expect(text(header({ kind: "downloading", version: "0.3.0" })).slice(2)).toEqual([" Downloading Lander 0.3.0…", ""]);
  const failure = "Lander 0.3.0 did not install: its checksum does not match. The installed binary did not change.";
  const failed = header({ kind: "failed", version: "0.3.0", failure });
  expect(text(failed).slice(2)).toEqual([" Lander 0.3.0 did not install: its checksum does not match. The installed binar…", ""]);
  expect(failed[2]?.parts[1]?.color).toBe("bad");
  expect(text(header({ kind: "failed", version: "0.2.9", failure })).slice(2)).toEqual([" Lander 0.3.0 is out, with 4 merged PRs. Press u to upgrade.", ""]);
});

test("the notice of rex takes its lines of the third of the rows first, and the reads that keep failing take the rest, with at least one line", () => {
  const notices = (height: number) => text(headerLines(work, { ...failing, rexFound: false }, "/home", { at: now, now }, { width: 80, height })).slice(2, -1);
  expect(notices(21)).toEqual([
    noRex,
    " Telemetry cannot read the options of the Linear team PD since 12m ago:",
    " Authentication required, not authenticated.",
    " Telemetry cannot read the review queue of the GitHub repository",
    " GClunies/lander since 3h ago: GitHub answered 401.",
    " and 1 more read keeps failing. Run lander doctor to see each one.",
  ]);
  expect(notices(6)).toEqual([noRex, " 3 reads keep failing. Run lander doctor to see each one."]);
  expect(notices(1)).toEqual([noRex, " 3 reads keep failing. Run lander doctor to see each one."]);
});
