import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid";
import { type Accessor, createSignal, Index, onCleanup } from "solid-js";
import type { Config } from "../../core/config/load.ts";
import type { TelemetryState } from "../../telemetry/process/background.ts";
import { install } from "../../telemetry/process/upgrade.ts";
import { nameOf } from "../keys.ts";
import type { Upgrade } from "./header.ts";
import { line, textLine, wrap } from "../lines.ts";
import { Colors, Row } from "../rows.tsx";
import { followTheme } from "../theme/follow-theme.ts";

/**
 * The frame in place of the board after a newer build migrated the database: the name of the board, and what to do, wrapped to the width,
 * in the colors of `theme`. `q` and ctrl+c quit, because the renderer of the board leaves ctrl+c to the board.
 */
export function NewerFrame(props: { theme: Config["theme"] }) {
  const renderer = useRenderer();
  const size = useTerminalDimensions();
  const theme = followTheme(() => props.theme);
  useKeyboard((key) => {
    if (nameOf(key) === "q" || (key.ctrl && key.name === "c")) renderer.destroy();
  });
  const lines = () => [
    textLine("◆ Lander", size().width, "accent", true),
    ...wrap("A newer build changed the database. Quit with q, and run lander again.", size().width - 2).map((text) => textLine(text, size().width, "bad")),
    line([], size().width),
  ];
  return (
    <Colors.Provider value={theme}>
      <box flexDirection="column" width="100%" height="100%" backgroundColor={theme().bg}>
        <Index each={lines()}>{(line) => <Row line={line()} />}</Index>
      </box>
    </Colors.Provider>
  );
}

/**
 * The key `u`, while the header names a release that is newer than this build: it installs that release over the binary of the board,
 * so the key installs the version that the user saw. `state` gives the install for the header: while it downloads, `u` does nothing,
 * and after a failure, the header shows its one line, the board keeps running, and `u` tries again. The end of the board stops the
 * download, so the board quits in time and installs nothing. After the install, the board ends, the terminal gets back its screen and its
 * mode, and the process runs the new binary with the arguments of the board, so the board of the new build takes the place of this board
 * in the same pane with the same process ID. A compiled binary has its own path in `process.execPath`, and its arguments after the first
 * two items of `process.argv`. When the exec fails, the new binary is installed, and the process prints one line and exits with 1.
 */
export function upgradeKey(telemetry: () => TelemetryState, renderer: ReturnType<typeof useRenderer>): { readonly press: () => void; readonly state: Accessor<Upgrade | undefined> } {
  const [state, setState] = createSignal<Upgrade>();
  const ended = new AbortController();
  onCleanup(() => ended.abort());
  const press = () => {
    const told = telemetry();
    if (told.kind !== "runs" || told.release === null || state()?.kind === "downloading") return;
    const { version } = told.release;
    setState({ kind: "downloading", version });
    install(told.release, process.execPath, ended.signal).then(
      async () => {
        if (ended.signal.aborted) return;
        renderer.destroy();
        await renderer.closed;
        try {
          // Lander runs only on macOS, where Bun has execve.
          process.execve!(process.execPath, [process.execPath, ...process.argv.slice(2)]);
        } catch (error) {
          console.error(`Lander ${version} is installed, but the board did not start again: ${error instanceof Error ? error.message : String(error)}. Run lander again.`);
          process.exitCode = 1;
        }
      },
      (error: Error) => {
        if (!ended.signal.aborted) setState({ kind: "failed", version, failure: error.message });
      },
    );
  };
  return { press, state };
}
