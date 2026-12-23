import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratchFolder } from "../scratch.ts";

export type RexSession = { readonly session_id: string; readonly label: string };

/**
 * A Rex server for the fake rex of `bin`, with the sessions in the order of `session.list`. A test runs the code under test in a process
 * with `env`, which finds the fake rex first on its PATH, because Bun finds a program on the PATH that its process started with. `calls`
 * gives the arguments of each call of the fake.
 */
export function fakeRex(sessions: readonly RexSession[]) {
  const folder = scratchFolder("lander-rex-");
  writeFileSync(join(folder, "sessions.json"), JSON.stringify({ sessions }));
  return {
    folder,
    env: { ...Bun.env, PATH: `${join(import.meta.dir, "bin")}:${Bun.env.PATH}`, LANDER_FAKE_REX: folder },
    calls: (): string[][] =>
      readFileSync(join(folder, "calls"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
  };
}
