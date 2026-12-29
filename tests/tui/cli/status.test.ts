import { expect, spyOn, test } from "bun:test";
import { printStatus } from "../../../src/cli/status.ts";
import type { HarnessAdapter, Status } from "../../../src/harness/contract.ts";
import { readAgents } from "../../../src/core/agent.ts";
import type { Control } from "../../../src/telemetry/agent.ts";
import { readProjectReviews } from "../../../src/core/project.ts";
import { startProjectReview } from "../../../src/telemetry/review/project.ts";
import { billing, reviewLaunched, settled, startAgent } from "../../telemetry/scene.ts";

/** The lines that `lander status` prints for the control, and its exit code. */
async function statusOf(control: Control, args: string[] = []) {
  const log = spyOn(console, "log").mockImplementation(() => undefined);
  const error = spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const code = await printStatus(control, args);
    return { code, out: log.mock.calls.map((call) => String(call[0])).join("\n"), err: error.mock.calls.map((call) => String(call[0])).join("\n") };
  } finally {
    log.mockRestore();
    error.mockRestore();
  }
}

/** A harness that gives no status, as a program gives none before it reports its first status. */
const silent = (adapter: HarnessAdapter): HarnessAdapter => ({ ...adapter, status: (): AsyncIterable<Status> => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => undefined) }) }) });

test("lander status prints each line of the board, the owner line above its Repos, with the status of each Issue that its Tracker gives and its stage, and the status and the tab of each agent that runs", async () => {
  const world = await billing();
  world.db.run(`UPDATE issue_project SET status_option = '{"id":"o1","name":"Todo"}' WHERE issue_id = 21`);
  await startAgent(world.control, { kind: "issue", reference: "#14" });
  const [agent] = readAgents(world.db, world.control.config);
  expect(await statusOf(world.control)).toEqual({
    code: 0,
    out: [
      "No owner · 1 Repo · 4 Issues",
      "data · 4 Issues",
      "  Billing · 0/3 done",
      "    #21 Invoice table · Todo · ready · no agent yet",
      "    #22 Invoice export · ready · no agent yet",
      "    #23 Invoice email · blocked · blocked by #21",
      "  No Project · 0/1 done",
      `    #14 One agent for one Issue · started · the agent has opened no PR · agent ● working · tab ${agent?.block}`,
    ].join("\n"),
    err: "",
  });
});

test("lander status shows no Repo that left the config, and no Issue or Project group of it, and the rows of that Repo stay", async () => {
  const world = await billing();
  world.db.exec(`
    INSERT INTO repo (id, name) VALUES (2, 'web');
    INSERT INTO project (id, tracker, source_id, title, url) VALUES (2, 'github', 'p2', 'Site', 'https://github.com/orgs/acme/projects/2');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (30, 2, 'github', 'acme/web', 'i30', '#30', 'Site header', '', 'https://github.com/acme/web/issues/30', 'open'),
      (31, 2, 'github', 'acme/web', 'i31', '#31', 'Invoice page', '', 'https://github.com/acme/web/issues/31', 'open');
    INSERT INTO issue_project (issue_id, project_id, position) VALUES (30, 2, 0), (31, 1, 0);
  `);
  expect(await statusOf(world.control)).toEqual({
    code: 0,
    out: [
      "No owner · 1 Repo · 4 Issues",
      "data · 4 Issues",
      "  Billing · 0/3 done",
      "    #21 Invoice table · ready · no agent yet",
      "    #22 Invoice export · ready · no agent yet",
      "    #23 Invoice email · blocked · blocked by #21",
      "  No Project · 0/1 done",
      "    #14 One agent for one Issue · ready · no agent yet",
    ].join("\n"),
    err: "",
  });
  expect(world.db.query("SELECT count(*) AS n FROM issue WHERE repo_id = 2").get()).toEqual({ n: 2 });
});

test("lander status prints the line of an offered Project review above the Repos, and the line of the Project review that runs with its agent", async () => {
  const world = await billing();
  world.db.exec(`
    UPDATE issue SET state = 'closed' WHERE id = 23;
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'flywheel');
    INSERT INTO work (id, agent_id, issue_id) VALUES (21, 1, 21), (22, 1, 22);
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES
      (5, 'acme/data', 5, 'change', 21, 5, 'h5', 0, 'merged', 'a5'),
      (6, 'acme/data', 6, 'change', 22, 6, 'h6', 0, 'merged', 'a6');
  `);
  const [offered] = (await statusOf(world.control)).out.split("\n");
  expect(offered).toBe("Project review · Billing · data · 3 Issues · 2 PRs");
  const [review] = readProjectReviews(world.db, world.control.config.repos);
  if (review === undefined) throw new Error("No Project review is offered.");
  await settled(reviewLaunched(startProjectReview(world.control, review)));
  const [agent] = readAgents(world.db, world.control.config);
  const [running] = (await statusOf(world.control)).out.split("\n");
  expect(running).toBe(`Project review · Billing · data · 3 Issues · 2 PRs · agent ● working · tab ${agent?.block}`);
});

test("lander status waits a short time for the status of an agent, and then names no status yet", async () => {
  const world = await billing();
  await startAgent(world.control, { kind: "issue", reference: "#14" });
  const control: Control = { ...world.control, adapterFor: (harness) => silent(world.control.adapterFor(harness)) };
  const started = Date.now();
  const { out } = await statusOf(control);
  expect(Date.now() - started).toBeLessThan(5_000);
  expect(out.split("\n").at(-1)).toMatch(/^ {4}#14 One agent for one Issue · started · the agent has opened no PR · agent no status yet · tab \S+$/);
});

test("lander status with no Repo names it, and an argument gives the usage", async () => {
  const world = await billing();
  world.db.exec("DELETE FROM blocked_by; DELETE FROM issue_project; DELETE FROM issue; DELETE FROM project; DELETE FROM repo;");
  expect(await statusOf(world.control)).toEqual({ code: 0, out: "No Repos yet.", err: "" });
  expect(await statusOf(world.control, ["now"])).toEqual({ code: 1, out: "", err: "Usage: lander status" });
});
