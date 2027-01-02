import { expect, test } from "bun:test";
import { readAgents } from "../../src/core/agent.ts";
import { recordSignal } from "../../src/core/signal.ts";
import { registration } from "../../src/harness/flywheel/index.ts";
import { type Contact, type Control, watchContact } from "../../src/telemetry/agent.ts";
import { superviseAgents } from "../../src/telemetry/supervise.ts";
import { scene, startAgent } from "../telemetry/scene.ts";
import { rexSessionId } from "./rex-session.ts";

// An agent with the installed flywheel. Run `bun run test:flywheel` while no other program opens a tab in the Rex session `data`: the tab of the agent opens in that session, which has the name of its Repo.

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
  "an agent with Flywheel opens one tab, takes a signal while it is idle, and resumes in a new tab after its tab closes",
  async () => {
    const world = await scene();
    world.db.run(
      "INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (40, 1, 'github', 'acme/data', 'i40', '#40', 'Reply with ok', 'Reply with the word ok and nothing else. Change no file.', 'https://github.com/acme/data/issues/40', 'open')",
    );
    const control: Control = { ...world.control, adapterFor: () => registration.adapter, now: Date.now };
    const before = await blocks();
    const { id, agent } = await startAgent(control, { kind: "issue", reference: "#40" });
    expect((await blocks()).filter((block) => !before.includes(block))).toEqual([agent.block]);

    const contacts: Contact[] = [];
    const errors: Error[] = [];
    const stop = watchContact(registration.adapter, agent, (contact) => contacts.push(contact), (error) => errors.push(error));
    await until(() => contacts.at(-1)?.kind === "idle");

    const warnings: string[] = [];
    const telemetry = superviseAgents(control, (message) => warnings.push(message), undefined, true, () => undefined, async () => undefined);
    const turns = contacts.length;
    recordSignal(world.db, {
      source_id: "comment:1",
      observed_at: Date.now(),
      pull_request_id: null,
      issue_id: 40,
      origin: "GitHub",
      fact: "A comment on #40 asks for a reply",
      action: "Reply with the word two and nothing else",
      url: "https://github.com/acme/data/issues/40#issuecomment-1",
      step: "review",
    });
    telemetry.reconcile();
    await until(() => contacts.slice(turns).some(({ kind }) => kind === "working") && contacts.at(-1)?.kind === "idle");
    expect(world.db.query("SELECT signal_id, agent_id FROM delivery").all()).toEqual([{ signal_id: 1, agent_id: id }]);
    stop();

    await Bun.$`rex block close -s ${agent.block} ${agent.block}`.quiet();
    await until(() => readAgents(world.db, world.control.config).some((row) => row.id === id && row.block !== agent.block));
    const [resumed] = readAgents(world.db, world.control.config);
    expect(resumed?.session).toBe(agent.session);
    expect((await blocks()).filter((block) => !before.includes(block))).toEqual([resumed?.block ?? ""]);
    expect({ errors, warnings }).toEqual({ errors: [], warnings: [] });
    telemetry.stop();
    await Bun.$`rex block close -s ${resumed?.block ?? ""} ${resumed?.block ?? ""}`.quiet();
  },
  timeout,
);
