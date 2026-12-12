import { expect, spyOn, test } from "bun:test";
import { printStatus } from "../../src/cli/status.ts";
import type { HarnessAdapter, Status } from "../../src/harness/contract.ts";
import { readMissions } from "../../src/core/mission.ts";
import type { Control } from "../../src/telemetry/mission.ts";
import { billing, startMission } from "../telemetry/scene.ts";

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

/** A harness that gives no status, as Flywheel gives none for a tab whose harness has no session yet. */
const silent = (adapter: HarnessAdapter): HarnessAdapter => ({ ...adapter, status: (): AsyncIterable<Status> => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => undefined) }) }) });

test("lander status prints each line of the board with its stage, and the status and the tab of each mission that runs", async () => {
  const world = await billing();
  await startMission(world.control, { kind: "issue", reference: "#14" }, "manual");
  const [mission] = readMissions(world.db, world.control.config);
  expect(await statusOf(world.control)).toEqual({
    code: 0,
    out: [
      "data · 4 Issues",
      "  Billing · 0/3 landed",
      "    #21 Invoice table · planned · no mission yet",
      "    #22 Invoice export · planned · no mission yet",
      "    #23 Invoice email · planned · blocked by #21",
      "  No Project · 0/1 landed",
      `    #14 Mission for one payload · working · no PR yet · mission ● working · tab ${mission?.block}`,
    ].join("\n"),
    err: "",
  });
});

test("lander status waits a short time for the status of a mission, and then names no status yet", async () => {
  const world = await billing();
  await startMission(world.control, { kind: "issue", reference: "#14" }, "manual");
  const control: Control = { ...world.control, adapterFor: (harness) => silent(world.control.adapterFor(harness)) };
  const started = Date.now();
  const { out } = await statusOf(control);
  expect(Date.now() - started).toBeLessThan(5_000);
  expect(out.split("\n").at(-1)).toMatch(/^ {4}#14 Mission for one payload · working · no PR yet · mission no status yet · tab \S+$/);
});

test("lander status with no Repo names it, and an argument gives the usage", async () => {
  const world = await billing();
  world.db.exec("DELETE FROM blocked_by; DELETE FROM issue; DELETE FROM project; DELETE FROM repo;");
  expect(await statusOf(world.control)).toEqual({ code: 0, out: "No Repos yet.", err: "" });
  expect(await statusOf(world.control, ["now"])).toEqual({ code: 1, out: "", err: "Usage: lander status" });
});
