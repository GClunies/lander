import { useTerminalDimensions } from "@opentui/solid";
import { type Accessor, createContext, Index, useContext } from "solid-js";
import type { Line, Part } from "./lines.ts";
import { type Menu, menuLines, menuTitle } from "./menu.ts";
import { landerTheme, type Theme, type Token } from "./theme.ts";

/** The colors of the board, which the board gives to each row and to the popup. */
export const Colors = createContext<Accessor<Theme>>(() => landerTheme);

/**
 * One line of the board, with the color of each part, and the band of the selected line in the color `band`. `onPress` runs on each
 * press of the left mouse button on the line.
 */
export function Row(props: { line: Line; band?: Token; onPress?: () => void }) {
  const theme = useContext(Colors);
  // The parts are spans of one text, so a change of the line keeps each renderable that the mouse can hit. A removed renderable leaves
  // the tree at once, and a turn of the wheel that hits it before the next frame goes nowhere.
  const style = (part: Part) => ({ fg: theme()[part.color ?? "text"], bold: part.bold });
  return (
    <box
      flexDirection="row"
      height={1}
      backgroundColor={props.line.band ? theme()[props.band ?? "raised"] : "transparent"}
      onMouseDown={(event) => {
        if (event.button === 0) props.onPress?.();
      }}
    >
      <text wrapMode="none">
        <Index each={props.line.parts}>{(part) => <span style={style(part())}>{part().text}</span>}</Index>
      </text>
    </box>
  );
}

/** The config menu as a popup over the list: from the line `top`, under the header, and at most `height` lines high, above the rule. */
export function MenuPopup(props: { menu: Menu; top: number; height: number }) {
  const size = useTerminalDimensions();
  const theme = useContext(Colors);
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
      borderColor={theme().lineFocus}
      title={menuTitle(props.menu)}
      titleColor={theme().text}
      paddingX={1}
      flexDirection="column"
      backgroundColor={theme().raised}
      zIndex={1}
    >
      <Index each={lines()}>{(line) => <Row line={line()} band="line" />}</Index>
    </box>
  );
}
