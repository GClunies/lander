import { expect, test } from "bun:test";
import { endAgent, endAsDone } from "../../../src/core/agent.ts";
import { addReruns, readReruns } from "../../../src/core/sync/rerun.ts";
import { sendReruns } from "../../../src/telemetry/pull-request/rerun.ts";
import { afterMerge, fakeGitHub, mergedPull, type MergeRun, seed } from "../fake-github.ts";

const path = "/repos/acme/data/actions/runs/17";
const post = `POST ${path}/rerun-failed-jobs`;
const failed = { id: 17, path: ".github/workflows/release.yml", event: "push", head_branch: "main", head_sha: mergedPull.merge, status: "completed", conclusion: "failure", run_attempt: 1, html_url: "https://github.com/acme/data/actions/runs/17" };
const running = { ...failed, status: "in_progress", conclusion: null, run_attempt: 2 };

/** A confirmed re-run on an Issue whose agent ended, with a fresh client for each send as after a restart. */
async function confirmed(progress: "in_progress" | "failure" = "failure") {
  const db = seed("acme/data", 12);
  db.exec(`
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (1, 1, 'github', 'acme/data', 'i14', '#14', 'Export', '', 'https://github.com/acme/data/issues/14', 'closed');
    UPDATE work SET issue_id = 1, request = NULL;
  `);
  const run: MergeRun = { id: 17, file: "release.yml", event: "push", progress };
  const polls = afterMerge({ runs: [run] });
  await polls.poll(db);
  expect(endAgent(db, 1, null, true, Date.now())).toBe("ended");
  if (progress === "in_progress") {
    run.progress = "failure";
    await polls.poll(db);
  }
  const ids = addReruns(db, 1, [{ id: 1, attempt: 1 }], Date.now());
  const requests: string[] = [];
  const warnings: string[] = [];
  const send = (...responses: (typeof failed | typeof running | Response)[]) => {
    const { github } = fakeGitHub((request) => {
      requests.push(request);
      return responses.shift();
    });
    return sendReruns({ db, github, now: Date.now, warn: (message) => warnings.push(message) });
  };
  const result = () => readReruns(db, { ids })[0];
  const stored = () => db.query("SELECT attempt, state FROM workflow_run").get();
  return { db, run, polls, send, result, stored, requests, warnings };
}

test("one confirm sends only the failed jobs and the poll follows the next attempt until it passes", async () => {
  const { db, run, polls, send, result, stored, requests } = await confirmed("in_progress");
  expect(await send(failed, new Response(null, { status: 201 }), running)).toBe(false);
  expect(requests).toEqual([`GET ${path}`, post, `GET ${path}`]);
  expect(result()).toMatchObject({ outcome: "done", accepted_at: expect.any(Number), sent_at: expect.any(Number) });
  expect(stored()).toEqual({ attempt: 2, state: "running" });
  expect(db.query("SELECT step FROM signal WHERE source_id = 'workflow_run:17:2:running:1'").get()).toEqual({ step: "qa" });
  run.attempt = 2;
  run.progress = "success";
  await polls.poll(db);
  expect(stored()).toEqual({ attempt: 2, state: "passed" });
  polls.requests.length = 0;
  await polls.poll(db);
  expect(polls.requests).toEqual([]);
  expect(() => endAsDone(db, 1, "Done", Date.now())).toThrow("Agent 1 ended already.");
});

test.each(["Resource not accessible by integration", "This workflow run is too old to re-run."])("a 403 restores the action: %s", async (message) => {
  const { db, send, result, warnings } = await confirmed();
  await send(failed, Response.json({ message }, { status: 403 }));
  expect(result()).toMatchObject({ outcome: "failed", reason: `GitHub refused the re-run: ${message}` });
  expect(warnings).toHaveLength(1);
  expect(addReruns(db, 1, [{ id: 1, attempt: 1 }], Date.now())).toHaveLength(1);
});

test.each([running, failed])("after an interrupted send, attempt $run_attempt gives no second POST", async (current) => {
  const { db, send, requests, result } = await confirmed();
  db.run("UPDATE workflow_rerun SET sent_at = 1");
  await send(current);
  expect(requests).toEqual([`GET ${path}`]);
  expect(result()?.outcome).toBe(current === running ? "done" : "failed");
});

test("an accepted request wakes the poll once and survives a later read error while the old attempt still shows", async () => {
  const { send, requests, result, warnings } = await confirmed();
  expect(await send(failed, new Response(null, { status: 201 }), failed)).toBe(true);
  expect(result()).toMatchObject({ outcome: null, accepted_at: expect.any(Number) });
  expect(await send(failed)).toBe(false);
  await send(new Response(null, { status: 403 }));
  expect(warnings).toHaveLength(1);
  expect(result()?.outcome).toBeNull();
  await send(running);
  expect(requests.filter((request) => request.startsWith("POST"))).toEqual([post]);
  expect(result()?.outcome).toBe("done");
});

test("a delayed list cannot undo a completed attempt from the direct read", async () => {
  const { db, run, polls, send, stored, requests } = await confirmed();
  run.progress = "in_progress";
  run.attempt = 2;
  const read = polls.github.get;
  polls.github.get = async (url, shape) => {
    const page = await read(url, shape);
    if (url.includes(`actions/runs?head_sha=${mergedPull.merge}`) && requests.length === 0) {
      await send(failed, new Response(null, { status: 201 }), { ...failed, run_attempt: 2, conclusion: "success", html_url: `${failed.html_url}/attempts/2` });
      expect(stored()).toEqual({ attempt: 2, state: "passed" });
    }
    return page;
  };
  await polls.poll(db);
  expect(stored()).toEqual({ attempt: 2, state: "passed" });
  expect(db.query("SELECT url FROM workflow_run").get()).toEqual({ url: `${failed.html_url}/attempts/2` });
  expect(requests).toContain(post);
});

test("a rate limit permits a later send, but a lost response leaves the send recorded", async () => {
  const { send, requests, result } = await confirmed();
  await send(failed, new Response(null, { status: 429 }));
  expect(result()).toMatchObject({ outcome: null, sent_at: null });
  await send(failed, new Response(null, { status: 502 }));
  expect(result()).toMatchObject({ outcome: null, sent_at: expect.any(Number) });
  await send(running);
  expect(result()?.outcome).toBe("done");
  expect(requests.filter((request) => request.startsWith("POST"))).toEqual([post, post]);
});

test("when a poll already saw the new attempt the send needs no request", async () => {
  const { db, run, polls, send, requests, result } = await confirmed();
  run.attempt = 2;
  run.progress = "success";
  await polls.poll(db);
  polls.requests.length = 0;
  await polls.poll(db);
  expect(polls.requests.length).toBeGreaterThan(0);
  await send();
  expect(requests).toEqual([]);
  expect(result()?.outcome).toBe("done");
});

test("a newer attempt recorded while the initial read waits prevents the POST", async () => {
  const { db, send, requests, result } = await confirmed();
  const sending = send(failed);
  db.run("UPDATE workflow_run SET attempt = 2, state = 'running'");
  await sending;
  expect(requests).toEqual([`GET ${path}`]);
  expect(result()).toMatchObject({ outcome: "done", sent_at: null });
});

test("a failed read after acceptance leaves the request pending without a second POST", async () => {
  const { send, result, requests } = await confirmed();
  await send(failed, new Response(null, { status: 201 }), new Response(null, { status: 403 }));
  expect(result()).toMatchObject({ outcome: null, accepted_at: expect.any(Number) });
  await send(running);
  expect(result()?.outcome).toBe("done");
  expect(requests.filter((request) => request.startsWith("POST"))).toEqual([post]);
});
