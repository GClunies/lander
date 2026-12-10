import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openUserDatabase } from "../../src/core/database.ts";
import { pollIssues } from "../../src/telemetry/tracker/issues.ts";
import { githubBefore } from "../telemetry/before.ts";
import { fakeGitHub, recording } from "../telemetry/fake-github.ts";
import { noLinear } from "../telemetry/fake-linear.ts";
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

    // 40 lines give each of the 21 Issues a line above the chat box.
    await using screen = openScreen(home, 100, 40);
    const frame = await screen.waitFor((lines) => rowOf(lines, "#34") !== undefined && lines[39]?.includes("q quit") === true);
    expect(frame.slice(0, 3).map((line) => line.trimEnd())).toEqual(["Lander  21 Issues · 21 planned", "▸ lander 21", "    Lander · 0/21 landed"]);
    expect(rowOf(frame, "#11")).toBe("      #11  Telemetry for Issues, Projects, and d…  planned · blocked by #7                       now");
    expect(rowOf(frame, "#14")).toBe("      #14  Mission for one payload: start, statu…  planned · blocked by #33, #5, #7, #8, #9      now");
    expect(rowOf(frame, "#33")).toBe("      #33  Configuration 2: the harness command,…  planned · no mission yet                      now");

    // The blockers close. The next poll writes the change, and the open board draws it with no restart.
    view = "now";
    await poll();
    db.close();
    const next = await screen.waitFor((lines) => rowOf(lines, "#11")?.includes("no mission yet") === true);
    expect(rowOf(next, "#11")).toBe("      #11  Telemetry for Issues, Projects, and d…  planned · no mission yet                      now");
    expect(rowOf(next, "#14")).toBe("      #14  Mission for one payload: start, statu…  planned · blocked by #33                      now");
    expect(github.warnings).toEqual([]);
  },
  { timeout: 20_000 },
);
