import { expect, test } from "bun:test";
import { openDatabase, userDatabaseFile } from "../../../../src/core/database.ts";
import { addCreate, readWrites } from "../../../../src/core/sync/write.ts";
import { board, github, linear, select } from "../scene.tsx";

test("a pending create of an Issue has a line under its Repo with its mark and a preview, and a failed one leaves the list", async () => {
  using shown = await board();
  const { db, waitFor, home } = shown;
  // The CLI adds the create in its own process, and telemetry settles it there.
  const other = openDatabase(userDatabaseFile(home));
  const id = addCreate(other, [{ name: "data", github: ["acme/data"], linear: ["DATA"] }], { repo: "data", tracker: "github", source: "acme/data" }, { title: "Refunds", body: "", labels: [], assignees: [], milestone: null, projects: [], status: null, priority: null, due_date: null }, Date.now());
  const pending = await waitFor((lines) => lines.some((line) => line.includes("Refunds")));
  // A create has no phase and no status: `+ new` stands under the heading Phase, and the cell of the status is blank.
  expect(pending[5]).toMatch(/^ +Refunds +◌ write pending {2}\+ new +now$/);
  expect(pending[5]?.indexOf("+ new")).toBe(pending[4]?.indexOf("Phase"));
  select(shown, 1);
  const preview = await waitFor((lines) => lines.some((line) => line.includes("Telemetry sends it")));
  expect(preview.map((line) => line.trim()).join(" ")).toContain("data · GitHub acme/data · ◌ pending Telemetry sends it, and the line becomes the Issue when GitHub or Linear shows it.");
  other.run("UPDATE write SET settled_at = ?, outcome = 'failed', reason = 'GitHub refused the create: Resource not accessible by integration' WHERE id = ?", [Date.now(), id]);
  const failed = await waitFor((lines) => !lines.some((line) => line.includes("Refunds")));
  expect(failed.some((line) => line.includes("write pending") || line.includes("GitHub refused the create"))).toBe(false);
  expect(readWrites(db, { ids: [id] })[0]?.issue_id).toBeNull();
  other.close();
}, 20_000);

test("n asks for the source of a Repo with two, then the title, opens the editor for the body, and adds the create of the Issue in the selected Project when the source offers it", async () => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  const creating = async (title: string) => {
    await setup.mockInput.typeText(title);
    setup.mockInput.pressEnter();
    await waitFor((lines) => lines.some((line) => line === ` Body of the new Issue "${title}"`));
  };
  // From the Project Payments, which the Linear team DATA offers.
  select(shown, linear - 1);
  setup.mockInput.pressKey("n");
  const sources = await waitFor((lines) => lines.some((line) => line.includes("GitHub acme/data")));
  expect(sources.some((line) => line.includes("New Issue in data"))).toBe(true);
  expect(sources.some((line) => line.includes("Linear DATA"))).toBe(true);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("New Issue in data › DATA")));
  // An empty title keeps the form open with the reason, before the editor opens.
  await setup.mockInput.typeText("  ");
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("The title of an Issue cannot be empty.")));
  setup.mockInput.pressBackspace();
  setup.mockInput.pressBackspace();
  await creating("Refunds");
  await setup.mockInput.typeText("Each refund.");
  setup.mockInput.pressKey("s", { ctrl: true });
  await waitFor((lines) => lines.map((line) => line.trim()).join(" ").includes('Pending: new Issue "Refunds" in DATA in the Project "Payments". Telemetry sends it.'));

  // From #14, which GitHub offers in no Project that the form offers, with an empty body.
  select(shown, github);
  setup.mockInput.pressKey("n");
  await waitFor((lines) => lines.some((line) => line.includes("GitHub acme/data")));
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("New Issue in data › acme/data")));
  await creating("Invoices");
  setup.mockInput.pressKey("s", { ctrl: true });
  await waitFor((lines) => lines.map((line) => line.trim()).join(" ").includes('Pending: new Issue "Invoices" in acme/data'));

  const creates = readWrites(db, "pending").flatMap((write) => (write.kind === "create" ? [write] : []));
  const fields = { labels: [], assignees: [], milestone: null, status: null, priority: null, due_date: null };
  expect(creates.map(({ tracker, source, value }) => ({ tracker, source, title: value.title, body: value.body, projects: value.projects }))).toEqual([
    { tracker: "linear", source: "DATA", title: "Refunds", body: "Each refund.", projects: [{ id: "lp1", name: "Payments" }] },
    { tracker: "github", source: "acme/data", title: "Invoices", body: "", projects: expect.any(Array) },
  ]);
  expect(creates[0]?.value).toMatchObject(fields);
  // A Linear create carries the UUID of its Issue from the start, so a create that runs again finds the Issue.
  expect(creates[0]?.source_id).toBe(`create:${creates[0]?.value.id}`);
}, 20_000);
