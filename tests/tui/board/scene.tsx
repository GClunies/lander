import { testRender } from "@opentui/solid";
import { Board, boardRenderer } from "../../../src/board/board.tsx";
import { loadConfig } from "../../../src/core/config/load.ts";
import { openUserDatabase } from "../../../src/core/database.ts";
import type { Control } from "../../../src/telemetry/agent.ts";
import type { TelemetryWatch } from "../../../src/telemetry/process/background.ts";
import { noTelemetry, scene } from "../../telemetry/scene.ts";

export const width = 100;
export const height = 30;

/**
 * The rows of the scene and more: #14 in the GitHub Project Billing with the status Todo, #15 with no Project and no status, the Linear Issue DATA-1 in
 * the Project Payments, DATA-2, the values that telemetry read for each source to pick, with the T-shirt estimate scale of DATA, and the
 * Linear teams DATA and OPS, of which only DATA is in a Repo.
 */
const seed = `
  INSERT INTO project (id, tracker, source_id, title, url) VALUES
    (1, 'github', 'p3', 'Billing', 'https://github.com/orgs/acme/projects/3'),
    (2, 'linear', 'lp1', 'Payments', 'https://linear.app/acme/project/payments');
  INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, status, status_position, phase, priority) VALUES
    (2, 1, 'github', 'acme/data', 'i15', '#15', 'Invoices', '', 'https://github.com/acme/data/issues/15', 'open', NULL, NULL, 'backlog', NULL),
    (3, 1, 'linear', 'DATA', 'l1', 'DATA-1', 'Rate limit the login', '', 'https://linear.app/acme/issue/DATA-1', 'open', '{"id":"w1","name":"Todo"}', 1, 'planned', 0),
    (4, 1, 'linear', 'DATA', 'l2', 'DATA-2', 'Retry the export job', '', 'https://linear.app/acme/issue/DATA-2', 'open', '{"id":"w1","name":"Todo"}', 1, 'planned', 0);
  INSERT INTO issue_project (issue_id, project_id, position, status_option) VALUES (1, 1, 0, '{"id":"s1","name":"Todo"}'), (3, 2, 0, NULL);
  INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES
    ('github', 'acme/data', 'label', NULL, 'l-bug', 'bug'),
    ('github', 'acme/data', 'label', NULL, 'l-doc', 'documentation'),
    ('github', 'acme/data', 'person', NULL, 'u-alice', 'alice'),
    ('github', 'acme/data', 'milestone', NULL, 'm1', 'v1'),
    ('github', 'acme/data', 'project', NULL, 'p3', 'Billing'),
    ('github', 'acme/data', 'project', NULL, 'p4', 'Roadmap'),
    ('github', 'acme/data', 'status', NULL, 'IS_kgAA', 'Draft'),
    ('github', 'acme/data', 'status', NULL, 'IS_kgAC', 'Backlog'),
    ('github', 'acme/data', 'status', NULL, 'IS_kgAD', 'Todo'),
    ('github', 'acme/data', 'status', NULL, 'IS_kgAE', 'In progress'),
    ('github', 'acme/data', 'status', NULL, 'IS_kgAI', 'In review'),
    ('github', 'acme/data', 'status', NULL, 'IS_kgAF', 'Done'),
    ('github', 'acme/data', 'status', NULL, 'IS_kgAG', 'Not planned'),
    ('github', 'acme/data', 'status', 'p3', 's1', 'Todo'),
    ('github', 'acme/data', 'status', 'p3', 's2', 'Done'),
    ('linear', 'DATA', 'label', NULL, 'll-bug', 'Bug'),
    ('linear', 'DATA', 'person', NULL, 'lu-bob', 'bob'),
    ('linear', 'DATA', 'project', NULL, 'lp1', 'Payments'),
    ('linear', 'DATA', 'milestone', 'lp1', 'lm1', 'Beta'),
    ('linear', 'DATA', 'status', NULL, 'w1', 'Todo'),
    ('linear', 'DATA', 'status', NULL, 'w2', 'In Progress'),
    ('linear', 'DATA', 'estimate', NULL, '1', 'XS'),
    ('linear', 'DATA', 'estimate', NULL, '2', 'S'),
    ('linear', 'DATA', 'estimate', NULL, '3', 'M'),
    ('linear', 'DATA', 'estimate', NULL, '5', 'L'),
    ('linear', 'DATA', 'estimate', NULL, '8', 'XL'),
    ('linear', 'DATA', 'team', NULL, 't-data', 'Data'),
    ('linear', 'OPS', 'team', NULL, 't-ops', 'Operations');
`;

/**
 * The board of the scene with the seed, in the database file of its home folder, so that another connection can write as telemetry does.
 * The Repo names the sources of the seed, acme/data and DATA, after the text `toml` of config.toml. The board is `width` by `height` cells,
 * and the watch of telemetry gives no state, unless the options give another size or watch. `restart` ends the board and gives a new one
 * on the same files.
 */
export async function board(options: { width?: number; height?: number; telemetry?: TelemetryWatch; toml?: string; faultsOf?: Control["faultsOf"] } = {}) {
  const { width: cols = width, height: rows = height, telemetry = noTelemetry, toml = "" } = options;
  const world = await scene();
  await Bun.write(world.configFile, `${toml}[[repos]]\npath = "${world.repo}"\ngithub = ["acme/data"]\nlinear = ["DATA"]\n`);
  const db = openUserDatabase(world.home);
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, status, status_position, phase) VALUES
      (1, 1, 'github', 'acme/data', 'i14', '#14', 'One agent for one Issue', 'Write one agent row.', 'https://github.com/acme/data/issues/14', 'open', '{"id":"IS_kgAD","name":"Todo"}', 2, 'planned');
    ${seed}
  `);
  const tabs = { focus: async () => undefined, close: async () => undefined };
  /** Draws the board with the config of config.toml, as a start of `lander` does. */
  const open = async () => {
    const config = await loadConfig(world.configFile);
    const control = { ...world.control, config, db, faultsOf: options.faultsOf ?? world.control.faultsOf };
    const setup = await testRender(() => <Board telemetry={telemetry} configFile={world.configFile} control={control} {...tabs} />, { ...boardRenderer, width: cols, height: rows, kittyKeyboard: true });
    const frame = () => setup.captureCharFrame().split("\n").slice(0, rows).map((line) => line.trimEnd());
    const waitFor = async (done: (lines: string[]) => boolean): Promise<string[]> => {
      for (const deadline = Date.now() + 5_000; Date.now() < deadline; await Bun.sleep(10)) {
        await setup.renderOnce();
        if (done(frame())) return frame();
      }
      throw new Error(`The board did not match:\n${frame().join("\n")}`);
    };
    await waitFor((lines) => lines.some((line) => line.includes("DATA-2")));
    return { setup, waitFor };
  };
  let shown = await open();
  return {
    ...world,
    db,
    ...shown,
    async restart() {
      shown.setup.renderer.destroy();
      shown = await open();
      return shown;
    },
    [Symbol.dispose]() {
      shown.setup.renderer.destroy();
      db.close();
    },
  };
}

/** The rule on the last line of the board, with the key hints at the right. */
export const keys = (hints: string) => ` ${"─".repeat(width - 6 - hints.length)} ${hints} ──`;

/** The cells from the left edge of the detail pane to its right column. */
const half = width / 2;
/** A line of the two columns of the fields in the detail pane. */
export const row = (left: string, right = "") => `${left.padEnd(half)}${right}`.trimEnd();
/** The cell of the selected field in the detail pane: the half of the line that starts with the marker. */
export function selectedCell(lines: string[]): string | undefined {
  const cells = lines.flatMap((line) => [line.slice(0, half).trimEnd(), line.slice(half)]);
  return cells.find((cell) => cell.startsWith("› "));
}
/** The rule under the title in the detail pane. */
export const titleRule = `  ${"━".repeat(width - 3)}`;

/** The text of the lines inside the border of the popup, with no cell of the list at the sides of the popup. */
export const inside = (lines: string[]) => lines.map((line) => line.replace(/^[^│]*│ /, "").replace(/ *│[^│]*$/, ""));

export type Shown = Awaited<ReturnType<typeof board>>;

/** Moves the selection to the line `at` of the list under the owner line, where line 0 is the Repo line. */
export function select({ setup }: Shown, at: number) {
  for (const key of ["k", "k", "k", "k", "k", "k", "k", "k", "k"]) setup.mockInput.pressKey(key);
  for (let step = 0; step <= at; step += 1) setup.mockInput.pressKey("j");
}

/** The lines of the list under the owner line acme: the Repo, Billing, #14, Payments, DATA-1, No Project, DATA-2, #15. */
export const github = 2;
export const linear = 4;

/** Clicks the button whose label is `label`, the first one from the top. */
export async function click({ setup, waitFor }: Shown, label: string) {
  const lines = await waitFor((shown) => shown.some((line) => line.includes(label)));
  const y = lines.findIndex((line) => line.includes(label));
  await setup.mockMouse.click(Bun.stringWidth(lines[y]?.slice(0, lines[y].indexOf(label)) ?? "") + 1, y);
}
