import { useTerminalDimensions } from "@opentui/solid";
import { type Accessor, createContext, Index, Show, useContext } from "solid-js";
import type { Button } from "./form/action.ts";
import { type PopupContent, popupRoom } from "./keys.ts";
import type { Line, Part } from "./lines.ts";
import { landerTheme, type Theme, type Token } from "./theme/theme.ts";

/** The colors of the board, which the board gives to each row and to the popup. */
export const Colors = createContext<Accessor<Theme>>(() => landerTheme);

/** The button at the cell `x` of the line, or undefined where the line has none. */
function buttonAt({ parts }: Line, x: number): Button | undefined {
  let end = 0;
  return parts.find(({ text }) => (end += Bun.stringWidth(text)) > x)?.button;
}

/**
 * One line of the board, with the color of each part, and the band of the selected line in the color `band`. A part with a `href`
 * is an underlined hyperlink of the terminal (OSC 8). `onPress` runs on each press of the left mouse button on the line,
 * with the button under the mouse.
 */
export function Row(props: { line: Line; band?: Token; onPress?: (button: Button | undefined) => void }) {
  const theme = useContext(Colors);
  // The parts are spans of one text, so a change of the line keeps each renderable that the mouse can hit. A removed renderable leaves
  // the tree at once, and a turn of the wheel that hits it before the next frame goes nowhere.
  const style = (part: Part) => ({ fg: theme()[part.color ?? "text"], bg: part.button !== undefined ? theme().line : part.band ? theme().raised : undefined, bold: part.bold, underline: part.underline === true || part.href !== undefined });
  return (
    <box
      flexDirection="row"
      height={1}
      backgroundColor={props.line.band ? theme()[props.band ?? "raised"] : "transparent"}
      onMouseDown={function (event) {
        if (event.button === 0) props.onPress?.(buttonAt(props.line, event.x - this.x));
      }}
    >
      <text wrapMode="none">
        <Index each={props.line.parts}>
          {(part) => (
            <Show when={part().href} fallback={<span style={style(part())}>{part().text}</span>}>
              {(url: Accessor<string>) => (
                <a href={url()} style={style(part())}>
                  {part().text}
                </a>
              )}
            </Show>
          )}
        </Index>
      </text>
    </box>
  );
}

/** A popup over the list, the config menu, the columns, or a form: from the line `top`, under the header, and at most `height` lines high, above the rule. `onPress` gets each click on its lines. */
export function Popup(props: { content: PopupContent; top: number; height: number; onPress: (button: Button | undefined) => void }) {
  const size = useTerminalDimensions();
  const theme = useContext(Colors);
  const room = () => popupRoom(size().width, props.height);
  const inner = () => Math.min(room().width, props.content.width ?? room().width);
  const width = () => inner() + 4;
  const lines = () => props.content.lines(inner(), room().height);
  return (
    <box
      position="absolute"
      top={props.top}
      left={props.content.width === undefined ? Math.floor((size().width - width()) / 2) : 2}
      width={width()}
      height={lines().length + 2}
      border
      borderStyle="rounded"
      borderColor={theme().lineFocus}
      title={props.content.title}
      titleColor={theme().text}
      paddingX={1}
      flexDirection="column"
      backgroundColor={theme().raised}
      zIndex={1}
    >
      <Index each={lines()}>{(line) => <Row line={line()} band="line" onPress={props.onPress} />}</Index>
    </box>
  );
}
