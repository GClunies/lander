import { expect, test } from "bun:test";
import { join } from "node:path";
import { endAgent, endAsDone } from "../../../src/core/agent.ts";
import { checkConfig } from "../../../src/core/config/load.ts";
import { addFollowUp, createFollowUp, dismissFollowUp, type FollowUpAction, readFollowUps } from "../../../src/core/sync/follow-up.ts";
import { readWrites } from "../../../src/core/sync/write.ts";
import { Refused } from "../../../src/telemetry/github.ts";
import { scratchFolder } from "../../scratch.ts";
import { syncWorld } from "../../telemetry/tracker/model.ts";

/**
 * The made-up Trackers of `syncWorld` with agent 1, which works on #14 and DATA-7, and agent 2, which works on #15 with a merged PR, so its
 * work is done. DATA-8 has no agent. `add` adds a follow-up to the Issue with the key, and `read` reads those of the Issue.
 */
async function followUps() {
  const world = syncWorld();
  const { db, idOf } = world;
  const root = scratchFolder("lander-follow-up-");
  await Bun.write(join(root, "data", ".lander.toml"), "rungs = []\n");
  const { repos } = await checkConfig(join(root, "config.toml"), `[[repos]]\npath = "${join(root, "data")}"\ngithub = ["acme/data"]\nlinear = ["DATA"]\n`);
  db.exec(`
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake'), (2, 1, 'fake');
    INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, ${idOf("#14")}), (2, 1, ${idOf("DATA-7")}), (3, 2, ${idOf("#15")});
    INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read) VALUES ('acme/data', 12, 'change', 3, 1, 'h1', 1, 'merged', 'm1', 1);
  `);
  const add = (key: string, title: string, body: string, action?: FollowUpAction) => addFollowUp(db, { id: idOf(key), key }, title, body, action);
  const read = (key: string) => readFollowUps(db, idOf(key));
  return { ...world, repos, add, read };
}

const open = { kind: "open", failure: null } as const;

const inGitHub = { repo: "data", tracker: "github", source: "acme/data" } as const;
const inLinear = { repo: "data", tracker: "linear", source: "DATA" } as const;

test("a follow-up needs an agent that runs on its Issue, a title, and a body, and a refused one is not stored", async () => {
  const { db, add, read } = await followUps();
  expect(() => add("DATA-8", "Docs", "The guide is old.")).toThrow("DATA-8 has no agent that runs, so Lander added no follow-up.");
  expect(() => add("#14", " \n", "The guide is old.")).toThrow("The title of a follow-up cannot be empty.");
  expect(() => add("#14", "Docs", " \n")).toThrow("The body of a follow-up says what is open, so it cannot be empty.");
  // An end at done keeps the work of the agent, so the Issue still names an agent, and that agent does not run.
  endAsDone(db, 2, "Done.", 20);
  expect(() => add("#15", "Docs", "The guide is old.")).toThrow("#15 has no agent that runs, so Lander added no follow-up.");
  endAgent(db, 1, null, true, 20);
  expect(["DATA-8", "#14", "#15"].map(read)).toEqual([[], [], []]);
});

test("the follow-ups of an Issue show after the end of its agent, at done or by hand, oldest first, and not while the agent runs", async () => {
  const { db, add, read } = await followUps();
  add("#14", "Docs", "The guide is old.\n");
  add("DATA-7", "Retry", "The import gives up.", "start");
  add("#14", "Tests", "No test covers the export.");
  add("#15", "Totals", "The report has no totals.");
  expect(["#14", "DATA-7", "#15"].map(read)).toEqual([[], [], []]);
  endAsDone(db, 2, "Done.", 20);
  expect(["#14", "DATA-7", "#15"].map(read)).toEqual([[], [], [{ id: 4, title: "Totals", body: "The report has no totals.", action: "create", result: open }]]);
  expect(endAgent(db, 1, null, true, 20)).toBe("ended");
  expect(["#14", "DATA-7"].map(read)).toEqual([
    [
      { id: 1, title: "Docs", body: "The guide is old.", action: "create", result: open },
      { id: 3, title: "Tests", body: "No test covers the export.", action: "create", result: open },
    ],
    [{ id: 2, title: "Retry", body: "The import gives up.", action: "start", result: open }],
  ]);
});

test("the create of a follow-up makes an Issue in the source of its Issue, with a body that names its Issue, and the follow-up is pending until it has the new Issue", async () => {
  const { db, repos, idOf, add, read, send, sent, github, linear } = await followUps();
  add("#14", "Docs", "The guide is old.");
  add("DATA-7", "Retry", "The import gives up.", "start");
  endAgent(db, 1, null, true, 20);
  const ids = [createFollowUp(db, repos, 1, inGitHub, " Docs: update the guide ", 30, true), createFollowUp(db, repos, 2, inLinear, "Retry", 30)];
  expect(readWrites(db, "pending").map(({ id, tracker, field, kind }) => ({ id, tracker, field, kind }))).toEqual([
    { id: ids[0] ?? 0, tracker: "github", field: "issue", kind: "create" },
    { id: ids[1] ?? 0, tracker: "linear", field: "issue", kind: "create" },
  ]);
  expect([...read("#14"), ...read("DATA-7")]).toEqual([
    { id: 1, title: "Docs: update the guide", body: "The guide is old.", action: "create", result: { kind: "pending" } },
    { id: 2, title: "Retry", body: "The import gives up.", action: "start", result: { kind: "pending" } },
  ]);
  await send();
  expect(sent).toEqual(["github create Docs: update the guide", "linear create Retry"]);
  const made = [...github.world.values(), ...linear.world.values()].filter(({ key }) => key === "#100" || key === "DATA-100");
  expect(made.map(({ source, body }) => ({ source, body }))).toEqual([
    { source: "acme/data", body: "The guide is old.\n\nFound during the work on #14." },
    { source: "DATA", body: "The import gives up.\n\nFound during the work on DATA-7." },
  ]);
  expect([...read("#14"), ...read("DATA-7")].map(({ result }) => result)).toEqual([
    { kind: "created", key: "#100", url: "https://example.com/#100", startAgent: true, hasAgent: false },
    { kind: "created", key: "DATA-100", url: "https://example.com/DATA-100", startAgent: false, hasAgent: false },
  ]);
  db.exec("INSERT INTO agent (id, repo_id, harness) VALUES (3, 1, 'fake')");
  db.run("INSERT INTO work (agent_id, issue_id) VALUES (3, ?)", [idOf("#100")]);
  expect(read("#14")[0]?.result).toMatchObject({ kind: "created", hasAgent: true });
  expect(endAgent(db, 3, null, true, 40)).toBe("ended");
  expect(read("#14")[0]?.result).toMatchObject({ kind: "created", hasAgent: true });
});

test("a follow-up whose create failed is open again with the reason and the title of the user, and a second create makes its Issue", async () => {
  const { db, repos, add, read, send, sent, writers } = await followUps();
  add("#14", "Docs", "The guide is old.");
  endAgent(db, 1, null, true, 20);
  const { create } = writers.github;
  writers.github.create = () => Promise.reject(new Refused("POST /graphql", "Issues are disabled for this repo", "refused"));
  createFollowUp(db, repos, 1, inGitHub, "Docs: update the guide", 30, true);
  await send();
  expect(read("#14")).toEqual([
    { id: 1, title: "Docs: update the guide", body: "The guide is old.", action: "create", result: { kind: "open", failure: "GitHub refused the write: Issues are disabled for this repo" } },
  ]);
  writers.github.create = create;
  createFollowUp(db, repos, 1, inGitHub, "Docs: update the guide", 40);
  expect(read("#14").map(({ result }) => result)).toEqual([{ kind: "pending" }]);
  await send();
  expect(read("#14").map(({ result }) => result)).toEqual([{ kind: "created", key: "#100", url: "https://example.com/#100", startAgent: false, hasAgent: false }]);
  expect(sent).toEqual(["github create Docs: update the guide"]);
});

test("a create with an empty title throws the reason and leaves the follow-up open, and a dismiss changes only its follow-up and adds no write", async () => {
  const { db, repos, add, read } = await followUps();
  add("#14", "Docs", "The guide is old.");
  add("#14", "Tests", "No test covers the export.");
  endAgent(db, 1, null, true, 20);
  expect(() => createFollowUp(db, repos, 1, inGitHub, " ", 30)).toThrow("The title of an Issue cannot be empty.");
  dismissFollowUp(db, 2, 30);
  expect(read("#14").map(({ title, result }) => ({ title, result }))).toEqual([
    { title: "Docs", result: open },
    { title: "Tests", result: { kind: "dismissed" } },
  ]);
  expect(readWrites(db, "pending")).toEqual([]);
});
