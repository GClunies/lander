import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid";
import { Index } from "solid-js";
import type { Config } from "../core/config/load.ts";
import { nameOf } from "./keys.ts";
import { line, textLine, wrap } from "./lines.ts";
import { Colors, Row } from "./rows.tsx";
import { followTheme } from "./theme/follow-theme.ts";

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
