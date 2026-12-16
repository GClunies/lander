import { expect, test } from "bun:test";
import { readMissions } from "../../src/core/mission.ts";
import { recordSignal } from "../../src/core/signal.ts";
import { registration } from "../../src/harness/flywheel/index.ts";
import { type Contact, type Control, watchContact } from "../../src/telemetry/mission.ts";
import { superviseMissions } from "../../src/telemetry/supervise.ts";
import { scene, startMission } from "../telemetry/scene.ts";
import { rexSessionId } from "./rex-session.ts";

// A mission with the installed flywheel. Run `bun run test:flywheel` while no other program opens a tab in the Rex session `data`: the tab of the mission opens in that session, which has the name of its Repo.

const timeout = 300_000;
const session = await rexSessionId("data");

/** The blocks of the Rex session of the Repo. */
async function blocks(): Promise<string[]> {
  return (await Bun.$`rex block ls -s ${session} --quiet --short=false`.text()).split("\n").filter((block) => block !== "");
}

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 240_000; !done(); await Bun.sleep(250)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 240 seconds.");
  }
}

test(
  "a mission with Flywheel opens one tab, takes a signal while it is idle, and resumes in a new tab after its tab closes",
  async () => {
    const world = await scene();
    world.db.run(
      "INSERT INTO issue (id, repo_id, tracker, source_id, key, title, body, url, state) VALUES (40, 1, 'github', 'i40', '#40', 'Reply with ok', 'Reply with the word ok and nothing else. Change no file.', 'https://github.com/acme/data/issues/40', 'open')",
    );
    const control: Control = { ...world.control, adapterFor: () => registration.adapter, now: Date.now };
    const before = await blocks();
    const { id, mission } = await startMission(control, { kind: "issue", reference: "#40" }, "manual");
    expect((await blocks()).filter((block) => !before.includes(block))).toEqual([mission.block]);

    const contacts: Contact[] = [];
    const errors: Error[] = [];
    const stop = watchContact(registration.adapter, mission, (contact) => contacts.push(contact), (error) => errors.push(error));
    await until(() => contacts.at(-1)?.kind === "idle");

    const warnings: string[] = [];
    const telemetry = superviseMissions(control, (message) => warnings.push(message), undefined);
    const turns = contacts.length;
    recordSignal(world.db, {
      source_id: "comment:1",
      observed_at: Date.now(),
      pull_request_id: null,
      issue_id: 40,
      fact: "Reply with the word two and nothing else",
      url: "https://github.com/acme/data/issues/40#issuecomment-1",
    });
    telemetry.reconcile();
    await until(() => contacts.slice(turns).some(({ kind }) => kind === "working") && contacts.at(-1)?.kind === "idle");
    expect(world.db.query("SELECT signal_id, mission_id FROM delivery").all()).toEqual([{ signal_id: 1, mission_id: id }]);
    stop();

    await Bun.$`rex block close -s ${mission.block} ${mission.block}`.quiet();
    await until(() => readMissions(world.db, world.control.config).some((row) => row.id === id && row.block !== mission.block));
    const [resumed] = readMissions(world.db, world.control.config);
    expect(resumed?.session).toBe(mission.session);
    expect((await blocks()).filter((block) => !before.includes(block))).toEqual([resumed?.block ?? ""]);
    expect({ errors, warnings }).toEqual({ errors: [], warnings: [] });
    telemetry.stop();
    await Bun.$`rex block close -s ${resumed?.block ?? ""} ${resumed?.block ?? ""}`.quiet();
  },
  timeout,
);
