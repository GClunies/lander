import { expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openDatabase, userDatabaseFile } from "../../../src/core/database.ts";
import { readWrites } from "../../../src/core/sync/write.ts";
import type { TelemetryState, TelemetryWatch } from "../../../src/telemetry/process/background.ts";
import { board, github, height, inside, select, type Shown, titleRule, width } from "./scene.tsx";

/**
 * Links of #14 that another process writes, as telemetry does: #15 blocks #14, #14 blocks #16, #17 is a sub-issue of #14, #14 is a
 * sub-issue of #18, and an agent runs on #14. The lines of the list: the Repo, Billing, #14, Payments, DATA-1, No Project, DATA-2, #15, #16,
 * #17, #18.
 */
function link({ home }: Shown) {
  const telemetry = openDatabase(userDatabaseFile(home));
  telemetry.exec(`
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (5, 1, 'github', 'acme/data', 'i16', '#16', 'Refunds', '', 'https://github.com/acme/data/issues/16', 'open'),
      (6, 1, 'github', 'acme/data', 'i17', '#17', 'Tax', '', 'https://github.com/acme/data/issues/17', 'open'),
      (7, 1, 'github', 'acme/data', 'i18', '#18', 'Epic', '', 'https://github.com/acme/data/issues/18', 'open');
    INSERT INTO blocked_by (issue_id, blocker_id) VALUES (1, 2), (5, 1);
    UPDATE issue SET parent_id = 1 WHERE id = 6;
    UPDATE issue SET parent_id = 7 WHERE id = 1;
    INSERT INTO agent (id, repo_id, harness, block, folder, started_at) VALUES (1, 1, 'fake', 'block-14', '${home}', 1000);
    INSERT INTO work (agent_id, issue_id) VALUES (1, 1);
  `);
  telemetry.close();
}

/** Each pending write as a test compares it. */
function pending(db: Database) {
  return readWrites(db, "pending").map(({ issue_id, field, kind, value }) => ({ issue_id, field, kind, value }));
}

/** The text of the screen as one line, with a text that wraps joined again. */
const joined = (lines: string[]) => lines.map((line) => line.trim()).join(" ");

test("x on an Issue with links opens a popup that names the effect, each link, and the agent, and the re-wire adds its writes before the delete", async () => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  link(shown);
  await waitFor((lines) => lines.some((line) => line.includes("#18")));
  select(shown, github);
  setup.mockInput.pressKey("x");
  const prompt = await waitFor((lines) => lines.some((line) => line.includes("Delete #14")));
  expect(prompt[3]?.trim()).toStartWith("╭─ Delete #14? ─");
  expect(inside(prompt.slice(4, 21))).toEqual([
    "#14 One agent for one Issue",
    "",
    "GitHub deletes #14 for good, and only an admin of acme/data can delete it.",
    "",
    "Blocked by #15 Invoices",
    "Blocks #16 Refunds",
    "Parent #18 Epic",
    "Sub-issues #17 Tax",
    "Agent #14 One agent for one Issue",
    "",
    "Re-wire, then delete:",
    "  #16 gets the blocker #15",
    "  #17 moves to the parent #18",
    "",
    "› Re-wire, then delete",
    "  Delete only (I clean up)",
    "  Cancel",
  ]);
  const hints = "↑ ↓ move  j k scroll  enter choose  esc close";
  expect(prompt[height - 1]).toBe(` ${"─".repeat(width - 6 - hints.length)} ${hints} ──`);

  setup.mockInput.pressEnter();
  const done = await waitFor((lines) => joined(lines).includes("Pending: delete #14"));
  expect(joined(done)).toContain("Pending: delete #14, after 2 writes that re-wire its links. Telemetry sends them.");
  expect(done.some((line) => line.includes("Delete #14"))).toBe(false);
  expect(pending(db)).toEqual([
    { issue_id: 5, field: "blockers", kind: "add", value: { id: "i15", key: "#15" } },
    { issue_id: 6, field: "parent", kind: "set", value: { id: "i18", key: "#18" } },
    { issue_id: 1, field: "issue", kind: "delete", value: { rewire: expect.any(Array) } },
  ]);

  // A second delete of #14 keeps the popup open with the reason of the refusal.
  setup.mockInput.pressKey("x");
  await waitFor((lines) => lines.some((line) => line.includes("Delete #14")));
  setup.mockInput.pressArrow("down");
  setup.mockInput.pressEnter();
  const refused = await waitFor((lines) => lines.some((line) => line.includes("is pending already")));
  expect(inside(refused).join(" ")).toContain("A delete of #14 is pending already.");
  expect(refused.some((line) => line.includes("Delete #14"))).toBe(true);
  expect(pending(db)).toHaveLength(3);
}, 20_000);

test("x on an Issue with links deletes only with the second answer, and cancel and esc add no write", async () => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  link(shown);
  await waitFor((lines) => lines.some((line) => line.includes("#18")));
  select(shown, github);
  const open = async () => {
    setup.mockInput.pressKey("x");
    await waitFor((lines) => lines.some((line) => line.includes("Delete #14")));
  };
  const closed = () => waitFor((lines) => !lines.some((line) => line.includes("Delete #14")));
  await open();
  setup.mockInput.pressEscape();
  await closed();
  await open();
  setup.mockInput.pressArrow("down");
  setup.mockInput.pressArrow("down");
  await waitFor((lines) => lines.some((line) => line.includes("› Cancel")));
  setup.mockInput.pressEnter();
  await closed();
  expect(pending(db)).toEqual([]);

  await open();
  setup.mockInput.pressArrow("down");
  setup.mockInput.pressEnter();
  const done = await waitFor((lines) => joined(lines).includes("Pending: delete #14"));
  expect(joined(done)).toContain("Pending: delete #14. Telemetry sends it.");
  expect(pending(db)).toEqual([{ issue_id: 1, field: "issue", kind: "delete", value: { rewire: [] } }]);
}, 20_000);

test("x on an Issue with no link asks in the rule with the effect in its Tracker, y deletes, another key does not, and a failed delete shows its reason", async () => {
  using shown = await board();
  const { setup, db, waitFor, home } = shown;
  // The lines of the list: the Repo, Billing, #14, Payments, DATA-1, No Project, DATA-2, #15.
  select(shown, 6);
  setup.mockInput.pressKey("x");
  const linear = await waitFor((lines) => joined(lines).includes("Delete DATA-2"));
  expect(joined(linear)).toContain("Delete DATA-2 Retry the export job? Linear moves DATA-2 to the trash for 30 days, with each of its sub-issues.");
  expect(joined(linear)).toContain("y yes  other key no");
  setup.mockInput.pressKey("n");
  await waitFor((lines) => !joined(lines).includes("Delete DATA-2"));
  expect(pending(db)).toEqual([]);

  // x in the detail pane of an Issue asks too.
  select(shown, 7);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.includes("  #15 · data · GitHub"));
  setup.mockInput.pressKey("x");
  const github = await waitFor((lines) => joined(lines).includes("Delete #15"));
  expect(joined(github)).toContain("Delete #15 Invoices? GitHub deletes #15 for good, and only an admin of acme/data can delete it.");
  setup.mockInput.pressKey("y");
  const asked = await waitFor((lines) => joined(lines).includes("Pending: delete #15. Telemetry sends it."));
  // The delete changes no field, so it marks none, and the title shows its outcome.
  expect(asked.slice(5, 8)).toEqual(["› Invoices", titleRule, ""]);
  const [write] = readWrites(db, "pending");
  expect(write).toMatchObject({ issue_id: 2, field: "issue", kind: "delete", value: { rewire: [] } });

  const telemetry = openDatabase(userDatabaseFile(home));
  telemetry.run("UPDATE write SET settled_at = ?, outcome = 'failed', reason = ? WHERE id = ?", [Date.now(), "GitHub refused the delete: Only an admin of acme/data can delete an Issue.", write?.id ?? 0]);
  const failed = await waitFor((lines) => joined(lines).includes("Failed:"));
  expect(joined(failed)).toContain("Failed: delete #15. GitHub refused the delete: Only an admin of acme/data can delete an Issue.");
  expect(failed.slice(5, 10)).toEqual(["› Invoices", titleRule, "  ✕ failed  delete", "  GitHub refused the delete: Only an admin of acme/data can delete an Issue.", ""]);
  telemetry.close();
}, 20_000);

test("x on a Project line names its Issues and the effect, the re-wire picks the Project that its Issues move to and then shows each write, and a failed delete of a Project shows its reason", async () => {
  using shown = await board();
  const { setup, db, waitFor, home } = shown;
  select(shown, 1);
  setup.mockInput.pressKey("x");
  const prompt = await waitFor((lines) => lines.some((line) => line.includes('Delete the Project "Billing"?')));
  expect(inside(prompt.slice(4, 15))).toEqual([
    'GitHub deletes the Project "Billing", and its Issues stay, with no item in it. Lander cannot',
    "count its Issues in Repos that Lander does not track.",
    "",
    "Issues #14 One agent for one Issue",
    "",
    "Re-wire, then delete:",
    "  Each of its Issues moves to a Project that you pick, or out of the Project.",
    "",
    "› Re-wire, then delete",
    "  Delete only (I clean up)",
    "  Cancel",
  ]);
  setup.mockInput.pressEnter();
  const pick = await waitFor((lines) => lines.some((line) => line.includes("› move to")));
  expect(inside(pick.slice(4, 10))).toEqual([
    "/▏",
    "Each Issue of the Project moves to the Project that you pick, or out of the Project with",
    "none. The next step shows each write.",
    "",
    "›   none  out of the Project",
    "    Roadmap",
  ]);
  await setup.mockInput.typeText("road");
  setup.mockInput.pressEnter();
  const confirm = await waitFor((lines) => lines.some((line) => line.includes("› move to Roadmap")));
  expect(confirm[3]?.trim()).toStartWith('╭─ Delete the Project "Billing"? › move to Roadmap ─');
  expect(inside(confirm.slice(4, 10))).toEqual(["Re-wire, then delete:", '  #14 moves to the Project "Roadmap"', '  #14 moves out of the Project "Billing"', "", "› Re-wire, then delete", "  Cancel"]);
  expect(pending(db)).toEqual([]);
  // esc goes back to the pick, and enter there shows the writes of the move again.
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines.some((line) => line.includes("/road▏")));
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("› move to Roadmap")));
  setup.mockInput.pressEnter();
  const done = await waitFor((lines) => joined(lines).includes("Pending: delete the Project"));
  expect(joined(done)).toContain('Pending: delete the Project "Billing", after 2 writes that re-wire its links. Telemetry sends them.');
  expect(pending(db)).toEqual([
    { issue_id: 1, field: "projects", kind: "add", value: { id: "p4", name: "Roadmap" } },
    { issue_id: 1, field: "projects", kind: "remove", value: { id: "p3", name: "Billing" } },
    { issue_id: null, field: "project", kind: "delete", value: { rewire: expect.any(Array) } },
  ]);

  // The Linear Project Payments: delete only.
  select(shown, 3);
  setup.mockInput.pressKey("x");
  const linear = await waitFor((lines) => lines.some((line) => line.includes('Delete the Project "Payments"?')));
  expect(inside(linear.slice(4, 6))).toEqual(['Linear moves the Project "Payments" to the trash, and archives each of its Issues. Lander', 'cannot count its Issues in Repos that Lander does not track.']);
  setup.mockInput.pressArrow("down");
  setup.mockInput.pressEnter();
  await waitFor((lines) => joined(lines).includes('Pending: delete the Project "Payments". Telemetry sends it.'));
  const write = readWrites(db, "pending").at(-1);
  expect(write).toMatchObject({ field: "project", kind: "delete", project: { title: "Payments" } });

  const telemetry = openDatabase(userDatabaseFile(home));
  telemetry.run("UPDATE write SET settled_at = ?, outcome = 'failed', reason = ? WHERE id = ?", [Date.now(), "Linear refused the delete: Forbidden.", write?.id ?? 0]);
  const failed = await waitFor((lines) => joined(lines).includes("Failed:"));
  expect(joined(failed)).toContain('Failed: delete the Project "Payments". Linear refused the delete: Forbidden.');
  telemetry.close();
}, 20_000);

test("x in the detail pane deletes the Issue or the Project of the pane, also when the selection moved under it, and over the texts of an agent it asks nothing", async () => {
  using shown = await board();
  const { setup, db, waitFor, home } = shown;
  select(shown, 1);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("https://github.com/orgs/acme/projects/3")));
  setup.mockInput.pressKey("x");
  await waitFor((lines) => lines.some((line) => line.includes('Delete the Project "Billing"?')));
  setup.mockInput.pressEscape();
  await waitFor((lines) => !lines.some((line) => line.includes('Delete the Project "Billing"?')));
  setup.mockInput.pressEscape();

  link(shown);
  await waitFor((lines) => lines.some((line) => line.includes("#18")));
  select(shown, github);
  setup.mockInput.pressKey("w");
  await waitFor((lines) => lines.some((line) => line.includes("Texts of agent 1")));
  setup.mockInput.pressKey("x");
  await setup.renderOnce();
  const texts = await waitFor((lines) => lines.some((line) => line.includes("Texts of agent 1")));
  expect(texts.some((line) => line.includes("Delete"))).toBe(false);

  // #15 closes while its detail pane shows, so it leaves the list, and the selection moves to the line at its place.
  setup.mockInput.pressEscape();
  select(shown, 7);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.includes("  #15 · data · GitHub"));
  const telemetry = openDatabase(userDatabaseFile(home));
  telemetry.run("UPDATE issue SET state = 'closed' WHERE id = 2");
  telemetry.close();
  setup.mockInput.pressKey("R");
  setup.mockInput.pressKey("x");
  await waitFor((lines) => lines.some((line) => line.includes("Delete #15?")));
  setup.mockInput.pressArrow("down");
  setup.mockInput.pressEnter();
  await waitFor((lines) => joined(lines).includes("Pending: delete #15"));
  expect(pending(db)).toEqual([{ issue_id: 2, field: "issue", kind: "delete", value: { rewire: [] } }]);
}, 20_000);

test("the text of a delete popup scrolls with j, k, and the wheel above its answers, so each line of a long text shows in an 80 by 24 terminal", async () => {
  using shown = await board({ width: 80, height: 24 });
  const { setup, db, waitFor, home } = shown;
  const parts = Array.from({ length: 24 }, (_, at) => ({ id: 10 + at, key: `#${100 + at}`, title: `Part ${at}` }));
  const telemetry = openDatabase(userDatabaseFile(home));
  for (const { id, key, title } of parts) {
    telemetry.run("INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, parent_id) VALUES (?, 1, 'github', 'acme/data', ?, ?, ?, '', ?, 'open', 1)", [id, `s${id}`, key, title, `https://github.com/acme/data/issues/${100 + id}`]);
  }
  telemetry.close();
  await waitFor((lines) => lines.some((line) => line.includes("#100")));
  select(shown, github);
  setup.mockInput.pressKey("x");
  await waitFor((lines) => lines.some((line) => line.includes("Delete #14")));
  /** The lines of the text of the popup, and its answers, which are the last three lines inside its border. */
  const popup = (lines: string[]) => {
    const inner = inside(lines.slice(lines.findIndex((line) => line.includes("╭")) + 1, lines.findIndex((line) => line.includes("╰"))));
    return { text: inner.slice(0, -4), answers: inner.slice(-3) };
  };
  const answers = ["› Re-wire, then delete", "  Delete only (I clean up)", "  Cancel"];
  const first = popup(await waitFor(() => true));
  expect(first.answers).toEqual(answers);
  const hints = "↑ ↓ move  j k scroll  enter choose  esc close";
  expect((await waitFor(() => true))[23]).toBe(` ${"─".repeat(80 - 6 - hints.length)} ${hints} ──`);

  await setup.mockMouse.scroll(40, 10, "down");
  const wheeled = popup(await waitFor((lines) => popup(lines).text[0] !== first.text[0]));
  expect(wheeled.text).toEqual([...first.text.slice(1), expect.any(String)]);
  setup.mockInput.pressKey("k");
  expect(popup(await waitFor((lines) => popup(lines).text[0] === first.text[0])).text).toEqual(first.text);

  // Each j shows one more line at the end of the text, until the last line shows, and the answers stay.
  const seen = [...first.text];
  for (let step = 0; step < 60; step += 1) {
    const before = popup(await waitFor(() => true));
    setup.mockInput.pressKey("j");
    await setup.renderOnce();
    const after = popup(await waitFor(() => true));
    expect(after.answers).toEqual(answers);
    if (after.text.join("\n") === before.text.join("\n")) break;
    expect(after.text.slice(0, -1)).toEqual(before.text.slice(1));
    seen.push(after.text.at(-1) ?? "");
  }
  expect(seen.length).toBeGreaterThan(first.text.length);
  expect(seen.slice(0, 2)).toEqual(["#14 One agent for one Issue", ""]);
  const body = seen.slice(2);
  const [effect, sub, rewire] = [body.slice(0, body.indexOf("")), body.slice(body.indexOf("") + 1, body.lastIndexOf("")), body.slice(body.lastIndexOf("") + 1)];
  expect(joined(effect)).toBe("GitHub deletes #14 for good, and only an admin of acme/data can delete it.");
  expect(joined(sub)).toBe(`Sub-issues ${parts.map(({ key, title }) => `${key} ${title}`).join(", ")}`);
  expect(rewire).toEqual(["Re-wire, then delete:", ...parts.map(({ key }) => `  ${key} moves to no parent`)]);

  setup.mockInput.pressEnter();
  await waitFor((lines) => joined(lines).includes("Pending: delete #14"));
  expect(pending(db)).toHaveLength(25);
}, 30_000);

test("x adds no write and says why while telemetry of another build runs, also when it starts to run while the popup is open", async () => {
  const states: ((state: TelemetryState) => void)[] = [];
  const watch: TelemetryWatch = (onState) => {
    states.push(onState);
    onState({ kind: "runs", failing: [], rexFound: true, resumed: [], release: null });
    return () => undefined;
  };
  using shown = await board({ telemetry: watch });
  const { setup, db, waitFor } = shown;
  const show = (state: TelemetryState) => states.forEach((onState) => onState(state));
  link(shown);
  await waitFor((lines) => lines.some((line) => line.includes("#18")));
  select(shown, github);
  setup.mockInput.pressKey("x");
  await waitFor((lines) => lines.some((line) => line.includes("Delete #14")));
  show({ kind: "other-build" });
  await waitFor((lines) => lines.some((line) => line.includes("telemetry of another build")));
  setup.mockInput.pressEnter();
  const refused = await waitFor((lines) => joined(lines).includes("Lander added no write"));
  expect(joined(inside(refused))).toContain("Telemetry of another build runs, and it may send a delete wrong, so Lander added no write. To restart telemetry, run: lander telemetry stop");
  expect(pending(db)).toEqual([]);

  setup.mockInput.pressEscape();
  await waitFor((lines) => !lines.some((line) => line.includes("Delete #14")));
  setup.mockInput.pressKey("x");
  const notice = await waitFor((lines) => joined(lines).includes("Lander added no write"));
  expect(notice.some((line) => line.includes("Delete #14"))).toBe(false);
  expect(joined(notice)).toContain("To restart telemetry, run: lander telemetry stop");

  show({ kind: "restarting" });
  await waitFor((lines) => lines.some((line) => line.includes("telemetry restarts")));
  setup.mockInput.pressKey("x");
  expect(joined(await waitFor((lines) => joined(lines).includes("Lander added no write")))).toContain("Press x again when the header shows telemetry live.");
  expect(pending(db)).toEqual([]);
}, 20_000);
