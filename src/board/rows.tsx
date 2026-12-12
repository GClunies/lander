import { useTerminalDimensions } from "@opentui/solid";
import { Index, Show } from "solid-js";
import type { Line } from "./lines.ts";
import { type Menu, menuLines, menuTitle } from "./menu.ts";
import { theme, type Token } from "./theme.ts";

/** One line of the board, with the color of each part, and the band of the selected line in the color `band`. */
export function Row(props: { line: Line; band?: Token }) {
  return (
    <box flexDirection="row" height={1} backgroundColor={props.line.band ? theme[props.band ?? "raised"] : "transparent"}>
      <Index each={props.line.parts}>
        {(part) => (
          <text wrapMode="none" fg={theme[part().color ?? "text"]}>
            <Show when={part().bold} fallback={part().text}>
              <b>{part().text}</b>
            </Show>
          </text>
        )}
      </Index>
    </box>
  );
}

/** The config menu as a popup over the list: from the line `top`, under the header, and at most `height` lines high, above the chat box. */
export function MenuPopup(props: { menu: Menu; top: number; height: number }) {
  const size = useTerminalDimensions();
  const width = () => Math.min(size().width - 4, 100);
  const lines = () => menuLines(props.menu, width() - 4, props.height - 2);
  return (
    <box
      position="absolute"
      top={props.top}
      left={Math.floor((size().width - width()) / 2)}
      width={width()}
      height={lines().length + 2}
      border
      borderStyle="rounded"
      borderColor={theme.lineFocus}
      title={menuTitle(props.menu)}
      titleColor={theme.text}
      paddingX={1}
      flexDirection="column"
      backgroundColor={theme.raised}
      zIndex={1}
    >
      <Index each={lines()}>{(line) => <Row line={line()} band="line" />}</Index>
    </box>
  );
}
