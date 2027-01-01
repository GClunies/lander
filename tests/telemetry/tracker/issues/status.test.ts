import { expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import type { StatusChange } from "../../../../src/core/sync/change.ts";
import { readIssueValues } from "../../../../src/core/sync/values.ts";
import { addEdit, deriveWrite } from "../../../../src/core/sync/write.ts";
import { inStatus, syncWorld } from "../model.ts";

// The writes of the status of a GitHub Issue itself, its issue status, next to the Status of its items in Projects.

const billing = { id: "p1", name: "Billing" };
const edit = (db: Database, id: number, value: StatusChange) => addEdit(db, readIssueValues(db, id), { field: "status", kind: "set", value }, 1_000);

test("the status of a GitHub Issue goes out as one change of the Issue itself, its write is done only when a read shows the status, and Done closes the row and Todo opens it", async () => {
  const { db, idOf, sent, send, outcomes, github } = syncWorld();
  const id = idOf("#14");
  const row = () => {
    const { state, phase, status } = readIssueValues(db, id).values;
    return { state, phase, status: status.map(({ option }) => option?.name) };
  };
  expect(row()).toEqual({ state: "open", phase: "backlog", status: [undefined, "Todo"] });
  edit(db, id, { project: null, name: "Done" });
  // The read right after the mutation still gives the Issue before it.
  github.state.lag = true;
  await send();
  expect(sent).toEqual(["github #14 status Done"]);
  expect(outcomes()).toEqual([{ field: "status", outcome: null, reason: null }]);
  expect(row()).toEqual({ state: "open", phase: "backlog", status: [undefined, "Todo"] });
  await send();
  expect(outcomes()).toEqual([{ field: "status", outcome: "done", reason: null }]);
  expect(row()).toEqual({ state: "closed", phase: "completed", status: ["Done", "Todo"] });
  edit(db, id, { project: null, name: "Todo" });
  await send();
  expect(sent).toEqual(["github #14 status Done", "github #14 status Todo"]);
  expect(row()).toEqual({ state: "open", phase: "planned", status: ["Todo", "Todo"] });
});

test("a status that a person set in GitHub after the last read of Lander stays, and the write is skipped with that status", async () => {
  const { db, idOf, sent, send, outcomes, github } = syncWorld();
  edit(db, idOf("#14"), { project: null, name: "Todo" });
  Object.assign(github.world.get("i14") ?? {}, inStatus("github", "In progress"));
  await send();
  expect(sent).toEqual([]);
  expect(outcomes()).toEqual([{ field: "status", outcome: "skipped", reason: 'The status of #14 in the GitHub repository acme/data changed to "In progress" after Lander read it, so Lander kept it.' }]);
});

test("a Status of a Project goes to the item in that Project only, also when the Issue has an issue status of the same name", async () => {
  const { db, idOf, sent, send, github } = syncWorld();
  db.run("INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES ('github', 'acme/data', 'status', 'p1', 'st3', 'Done')");
  edit(db, idOf("#14"), { project: billing, name: "Done" });
  await send();
  expect(sent).toEqual(["github #14 status Billing Done"]);
  expect(github.world.get("i14")).toMatchObject({ state: "open", status: null });
});

test("a status that Lander set in each Project is no value of Lander for the status of the Issue itself, so the same status there is of a person and stays", async () => {
  const { db, idOf, sent, send, outcomes, github } = syncWorld();
  deriveWrite(db, idOf("#14"), "status:github:i14:1:m1", { field: "status", kind: "set", value: { project: "each", name: "Done" } }, 1_000);
  edit(db, idOf("#14"), { project: null, name: "Todo" });
  Object.assign(github.world.get("i14") ?? {}, inStatus("github", "Done"));
  await send();
  expect(sent).toEqual(["github #14 status Billing Done"]);
  expect(outcomes().map(({ outcome }) => outcome)).toEqual(["done", "skipped"]);
});
