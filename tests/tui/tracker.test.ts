import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openUserDatabase } from "../../src/core/database.ts";
import { pollIssues } from "../../src/telemetry/tracker/issues.ts";
import { githubBefore } from "../telemetry/tracker/before.ts";
import { fakeGitHub, recording } from "../telemetry/fake-github.ts";
import { noLinear } from "../telemetry/tracker/fake-linear.ts";
import { openScreen } from "./screen.ts";

const rowOf = (lines: string[], key: string) => lines.find((line) => line.startsWith(`      ${key} `))?.trimEnd();

test(
  "the board shows each Issue that telemetry wrote as planned, blocked by the ID of each open blocker, and draws the next poll",
  async () => {
    const responses = await recording("github-GClunies-lander-issues");
    const before = githubBefore(responses);
    let view: "before" | "now" = "before";
    const github = fakeGitHub((request) => (request.startsWith('POST /graphql {"owner":') && view === "before" ? before : responses[request]));
    const home = await mkdtemp(join(tmpdir(), "lander-home-"));
    const db = openUserDatabase(home);
    const poll = () => pollIssues(db, { github: github.github, linear: noLinear }, [{ name: "lander", github: ["GClunies/lander"], linear: [] }], (message) => github.warnings.push(message), Date.now);
    await poll();

    // 40 lines give each of the 17 Issues a line above the chat box.
    await using screen = await openScreen(home, { cols: 100, rows: 40 });
    const frame = await screen.waitFor((lines) => rowOf(lines, "#24") !== undefined && lines[39]?.includes("q quit") === true);
    expect(frame.slice(0, 3).map((line) => line.trimEnd())).toEqual(["Lander  17 Issues · 17 planned", "▸ lander 17", "    Lander · 0/17 landed"]);
    expect(rowOf(frame, "#11")).toBe("      #11  Telemetry for Issues, Projects, and d…  planned · blocked by #7                       now");
    expect(rowOf(frame, "#14")).toBe("      #14  Mission for one payload: start, statu…  planned · blocked by #7, #9                   now");
    expect(rowOf(frame, "#12")).toBe("      #12  Claude adapter                          planned · no mission yet                      now");

    // The blockers close. The next poll writes the change, and the open board draws it with no restart.
    view = "now";
    await poll();
    db.close();
    const next = await screen.waitFor((lines) => rowOf(lines, "#15")?.includes("no mission yet") === true);
    expect(rowOf(next, "#15")).toBe("      #15  Board chat input                        planned · no mission yet                      now");
    expect(rowOf(next, "#20")).toBe("      #20  Rungs: the live and promote strategie…  planned · blocked by #16                      now");
    expect(github.warnings).toEqual([]);
  },
  { timeout: 20_000 },
);
