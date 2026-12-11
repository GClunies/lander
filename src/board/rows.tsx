import { useTerminalDimensions } from "@opentui/solid";
import { Index } from "solid-js";
import type { Color, Line } from "./lines.ts";
import { type Menu, menuLines, menuTitle } from "./menu.ts";

const colors: Record<Color | "plain", string> = { plain: "#ffffff", dim: "#8a8a8a", good: "#87c38a", bad: "#e5787a" };
const band = "#1d4a4f";
const popup = "#141414";

/** One line of the board, with the color of each part, and the band of the selected line. */
export function Row(props: { line: Line }) {
  return (
    <box flexDirection="row" height={1} backgroundColor={props.line.band ? band : "transparent"}>
      <Index each={props.line.parts}>{(part) => <text wrapMode="none" fg={colors[part().color ?? "plain"]}>{part().text}</text>}</Index>
    </box>
  );
}

/** The config menu as a popup over the board, below the header and above the footer. */
export function MenuPopup(props: { menu: Menu }) {
  const size = useTerminalDimensions();
  const width = () => Math.min(size().width - 4, 100);
  const lines = () => menuLines(props.menu, width() - 4, size().height - 4);
  return (
    <box
      position="absolute"
      top={1}
      left={Math.floor((size().width - width()) / 2)}
      width={width()}
      height={lines().length + 2}
      border
      borderStyle="rounded"
      title={menuTitle(props.menu)}
      paddingX={1}
      flexDirection="column"
      backgroundColor={popup}
      zIndex={1}
    >
      <Index each={lines()}>{(line) => <Row line={line()} />}</Index>
    </box>
  );
}
