import { expect, test } from "bun:test";
import { z } from "zod";
import { readWorkRows } from "../../src/core/rows.ts";
import { stage } from "../../src/core/stage.ts";
import { fakeGitHub, recording, seed } from "./fake-github.ts";

// devopness/devopness PR 4014, recorded after its merge. Each view shows the PR as GitHub showed it at one time:
// the head commit of that time, the check runs of that commit, and the reviews that were submitted by then.
const repo = "/repos/devopness/devopness";
const first = "2258adcc43386870d2413db4ce750ccff2e28014";
const fourth = "85ae0e92f804b35f44d7c82439f64e63089d8610";
const last = "51aee48f7083a1f0c05b183d7f19be3a9be525cf";
const merge = "2826a8fc7fe36888ed867d0743de049d128f6a22";

test("the stage of a recorded PR goes from open, to a failed required check, to mergeable with a change request, to mergeable with an approval, to merged", async () => {
  const responses = await recording("devopness-devopness-4014");
  const pull = z.looseObject({ head: z.looseObject({}) }).parse(responses[`GET ${repo}/pulls/4014`]);
  const reviews = z.array(z.unknown()).parse(responses[`GET ${repo}/pulls/4014/reviews?per_page=100`]);
  const open = (head: string) => ({ ...pull, state: "open", merged: false, head: { ...pull.head, sha: head } });
  const views: { at: string; view: Record<string, unknown>; stage: ReturnType<typeof stage> }[] = [
    {
      at: "15:08:57, the PR opens before CI starts, and GitHub requires seven checks",
      view: { "pulls/4014": open(first), [`commits/${first}/check-runs?per_page=100`]: { check_runs: [] }, "pulls/4014/reviews?per_page=100": [] },
      stage: {
        kind: "ci",
        failed: false,
        reason: [
          "Validate PR title",
          "Verify Web App CI",
          "Verify build of Docs web app",
          "Verify build of SDK-JS",
          "Verify build of SDK-Python",
          "Verify build of UI-React",
          "Verify sync of package versions",
        ]
          .map((name) => `check \`${name}\` has not started`)
          .join(", ")
          .replace(/^/, "waiting for CI: "),
      },
    },
    {
      at: "15:11:14, three checks of the first commit failed, and GitHub requires one of them",
      view: { "pulls/4014": open(first), "pulls/4014/reviews?per_page=100": [] },
      stage: { kind: "ci", failed: true, reason: "check `Verify Web App CI` failed" },
    },
    {
      at: "15:42:00, each check of the fourth commit passed, and Greptile commented",
      view: { "pulls/4014": open(fourth), "pulls/4014/reviews?per_page=100": reviews.slice(0, 1) },
      stage: { kind: "mergeable", pull_request_id: 1, asks: false, reason: "waiting for a review" },
    },
    {
      at: "16:02:12, jfoliveira requested changes",
      view: { "pulls/4014": open(fourth), "pulls/4014/reviews?per_page=100": reviews.slice(0, 2) },
      stage: { kind: "mergeable", pull_request_id: 1, asks: false, reason: "changes requested by jfoliveira" },
    },
    {
      at: "16:25:50, jfoliveira approved the last commit",
      view: { "pulls/4014": open(last) },
      stage: { kind: "mergeable", pull_request_id: 1, asks: false, reason: "approved by jfoliveira" },
    },
    {
      at: "16:26:05, the PR merged",
      view: {},
      stage: { kind: "merged", next: { pull_request_id: 1, commit: merge, rung: { id: 1, name: "dev" } }, reason: "waiting for dev" },
    },
  ];

  const db = seed("devopness/devopness", 4014, ["dev"]);
  let view: Record<string, unknown> = {};
  const github = fakeGitHub((request) => {
    const path = request.slice(`GET ${repo}/`.length);
    return request.startsWith(`GET ${repo}/`) && Object.hasOwn(view, path) ? view[path] : responses[request];
  });
  const seen = [];
  for (const step of views) {
    view = step.view;
    await github.poll(db);
    const rows = readWorkRows(db, 1);
    seen.push({ at: step.at, stage: rows === undefined ? undefined : stage(rows) });
  }
  expect(seen).toEqual(views.map(({ at, stage }) => ({ at, stage })));
  expect(github.warnings).toEqual([]);
});
