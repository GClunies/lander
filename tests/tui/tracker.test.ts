import { expect, test } from "bun:test";
import { openUserDatabase } from "../../src/core/database.ts";
import { pollIssues, sourceMarks } from "../../src/telemetry/tracker/issues.ts";
import { githubBefore } from "../telemetry/tracker/before.ts";
import { fakeGitHub, recording } from "../telemetry/fake-github.ts";
import { noLinear } from "../telemetry/tracker/fake-linear.ts";
import { configureRepos, openScreen } from "./screen.ts";
import { scratchFolder } from "../scratch.ts";
import { withProjects } from "../telemetry/tracker/fake-projects.ts";
import { ownerLine } from "./board/list/seed.ts";

/** The row of the Issue, whose ID is right-aligned in the column that ends at the tenth cell. */
const rowOf = (lines: string[], key: string) => lines.find((line) => line.startsWith(`${key.padStart(10)} `))?.trimEnd();

test(
  "the board shows each Issue that telemetry wrote with its phase, its status, and its first open blocker with the count of the others, and draws the next poll",
  async () => {
    const responses = await recording("github-GClunies-lander-issues");
    const before = githubBefore(responses);
    let view: "before" | "now" = "before";
    const github = fakeGitHub(withProjects((request) => (request.startsWith('POST /graphql {"owner":') && view === "before" ? before : responses[request])));
    const home = scratchFolder("lander-home-");
    await configureRepos(home, { lander: "rungs = []\n" });
    const db = openUserDatabase(home);
    const poll = () => pollIssues(db, { github: github.github, linear: noLinear }, [{ name: "lander", github: ["GClunies/lander"], linear: [] }], sourceMarks(), ({ error }) => github.warnings.push(error.message), Date.now);
    await poll();

    // 41 lines give each of the 17 Issues a line above the preview and the rule.
    await using screen = await openScreen(home, { cols: 100, rows: 41 });
    const frame = await screen.waitFor((lines) => rowOf(lines, "#24") !== undefined && lines[40]?.includes("q quit") === true);
    expect(frame.slice(0, 6).map((line) => line.trimEnd())).toEqual([
      ` ◆ Lander${" ".repeat(64)}● telemetry live  read now`,
      " 17 Issues  ○ 17 Backlog",
      "",
      ownerLine("1 Repo · 17 Issues", { chosen: true }),
      "   lander  17 Issues                                            Phase  Status     Blockers  Updated",
      "     Lander  ━━━━━━━━━━  0/17 closed",
    ]);
    expect(rowOf(frame, "#11")).toBe("       #11  Telemetry for Issues, Projects, and dependencies …    ○    No status  #7            now");
    expect(rowOf(frame, "#14")).toBe("       #14  One agent for one Issue: start, status, signal de…    ○    No status  #7 +1         now");
    expect(rowOf(frame, "#12")).toBe("       #12  Claude adapter                                        ○    No status                now");

    // The blockers close. The next poll writes the change, and the open board draws it with no restart.
    view = "now";
    await poll();
    db.close();
    const next = await screen.waitFor((lines) => lines[1]?.includes("Completed") === true);
    expect(next[1]?.trimEnd()).toBe(" 17 Issues  ○ 9 Backlog  ✓ 8 Completed");
    expect(next[5]?.trimEnd()).toBe("     Lander  ━━━━━━━━━━  8/17 closed");
    expect(rowOf(next, "#15")).toBe("       #15  Board chat input                                      ○    No status                now");
    expect(rowOf(next, "#20")).toBe("       #20  Rungs: the live and promote strategies, and promo…    ○    No status  #16           now");
    expect(github.warnings).toEqual([]);
  },
  { timeout: 20_000 },
);
