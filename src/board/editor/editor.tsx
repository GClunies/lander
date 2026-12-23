import { getTreeSitterClient, type KeyBinding, type KeyEvent, type SimpleHighlight, type StyleDefinitionInput, SyntaxStyle, type TextareaRenderable } from "@opentui/core";
import { useRenderer, useTerminalDimensions } from "@opentui/solid";
import { createEffect, createMemo, on, onCleanup, onMount, useContext } from "solid-js";
import { line } from "../lines.ts";
import { Colors, Row } from "../rows.tsx";
import type { Theme } from "../theme/theme.ts";
import { savedText, spansOf } from "./text.ts";

/**
 * What the editor edits: its title, the text that it opens with, and what it does with the text as a save writes it. `changed` gets each
 * text that differs from the text before it, while the editor shows, `save` gets the text on ctrl+s, and `leave` gets on esc the text as
 * it is each time that it is read, so an answer after esc acts on the text that the editor shows then.
 */
type EditorProps = { title: string; start: string; changed: (text: string) => void; save: (text: string) => void; leave: (text: () => string) => void };

/** The Markdown colors of the theme, by the group of a highlight. A group with no color of its own takes the color of the group that holds it. */
function markdownStyles(theme: Theme): Record<string, StyleDefinitionInput> {
  return {
    "markup.heading": { fg: theme.accent, bold: true },
    "markup.strong": { bold: true },
    "markup.italic": { italic: true },
    "markup.strikethrough": { strikethrough: true },
    "markup.raw": { fg: theme.good },
    "markup.link": { fg: theme.accent, underline: true },
    "markup.link.url": { fg: theme.muted, underline: true },
    "markup.list": { fg: theme.warn },
    "markup.quote": { fg: theme.muted, italic: true },
    "punctuation.special": { fg: theme.faint },
    label: { fg: theme.muted },
    keyword: { fg: theme.bad },
    string: { fg: theme.good },
    number: { fg: theme.warn },
    constant: { fg: theme.warn },
    type: { fg: theme.warn },
    function: { fg: theme.accent },
    comment: { fg: theme.faint, italic: true },
  };
}

/** home and end move in the line, as in a text field, in place of the start and the end of the text. */
const lineKeys: KeyBinding[] = [
  { name: "home", action: "line-home" },
  { name: "end", action: "line-end" },
  { name: "home", shift: true, action: "select-line-home" },
  { name: "end", shift: true, action: "select-line-end" },
];

/** The wait after the last change before the highlights of the text are read again, so a run of keys reads them one time. */
const highlightWait = 150;

/**
 * The editor of a Markdown text, in place of the detail pane: its title, and under it the text, which has the focus. tab adds two spaces,
 * cmd+c copies the selection to the clipboard with OSC 52, and each other key that OpenTUI gives the textarea edits the text, with undo,
 * selection, wrap, and paste. The highlights of the Markdown are read in the thread of tree-sitter after each pause of the typing, and
 * painted line by line, because a conversion of the indexes of the whole text blocks the typing in a long text.
 */
export function Editor(props: EditorProps) {
  const renderer = useRenderer();
  const size = useTerminalDimensions();
  const theme = useContext(Colors);
  const { start } = props;
  let area: TextareaRenderable | undefined;
  // The textarea gives a change once when it mounts, with no key, so a text is a change only when it differs from the text before it.
  let last = start;
  // OpenTUI gives a change in a microtask, so a change of the keys of one read of the terminal comes after a key that ends the editor.
  let closed = false;
  const style = createMemo(() => {
    const made = SyntaxStyle.fromStyles(markdownStyles(theme()), renderer.nativeScene);
    onCleanup(() => made.destroy());
    return made;
  });
  const styleOf = (group: string): number | null => {
    for (let name = group; ; name = name.slice(0, name.lastIndexOf("."))) {
      const id = style().resolveStyleId(name);
      if (id !== null || !name.includes(".")) return id;
    }
  };
  let version = 0;
  const paint = async () => {
    if (area === undefined) return;
    const text = area.plainText;
    const mine = ++version;
    // The end of the renderer destroys the client of tree-sitter, which rejects the read that runs.
    const read = getTreeSitterClient().highlightOnce(text, "markdown");
    const { highlights = [] } = await read.catch((error: unknown): { highlights?: SimpleHighlight[] } => {
      if (renderer.isDestroyed) return {};
      throw error;
    });
    if (mine !== version || area.isDestroyed) return;
    const shown = area;
    const ids = new Map<string, number | null>();
    const styleId = (group: string): number | null => {
      if (!ids.has(group)) ids.set(group, styleOf(group));
      return ids.get(group) ?? null;
    };
    // A group with no color gives no span, so its highlights cost no measure.
    const styled = highlights.filter(([, , group]) => styleId(group) !== null);
    shown.clearAllHighlights();
    for (const span of spansOf(text, styled, (slice) => shown.editBuffer.measureText(slice))) {
      const id = styleId(span.group);
      if (id !== null) shown.addHighlight(span.row, { start: span.start, end: span.end, styleId: id, priority: span.priority });
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const repaint = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void paint(), highlightWait);
  };
  onCleanup(() => {
    closed = true;
    clearTimeout(timer);
    version += 1;
  });
  createEffect(on(style, repaint, { defer: true }));
  onMount(() => {
    area?.focus();
    void paint();
  });
  const text = () => savedText(start, area?.plainText ?? "");
  const changed = () => {
    if (closed) return;
    const now = text();
    if (now === last) return;
    last = now;
    props.changed(now);
    repaint();
  };
  // A copy with no selection keeps the clipboard.
  const copy = (selected: string) => selected !== "" && renderer.copyToClipboardOSC52(selected);
  const press = (key: KeyEvent) => {
    const plain = !key.ctrl && !key.meta && !key.super;
    if (plain && key.name === "tab" && !key.shift) area?.insertText("  ");
    else if (key.super && key.name === "c") copy(area?.getSelectedText() ?? "");
    else if (key.ctrl && key.name === "s") props.save(text());
    else if (key.name === "escape") props.leave(text);
    else return;
    key.preventDefault();
  };
  return (
    <box flexDirection="column" flexGrow={1}>
      <Row line={line([{ text: " " }, { text: props.title, bold: true }], size().width)} />
      <Row line={line([], size().width)} />
      <box flexGrow={1} paddingLeft={2} paddingRight={1}>
        <textarea
          ref={(node: TextareaRenderable) => (area = node)}
          initialValue={start}
          flexGrow={1}
          wrapMode="word"
          selectionOccupancy="boundary"
          keyBindings={lineKeys}
          syntaxStyle={style()}
          textColor={theme().text}
          focusedTextColor={theme().text}
          backgroundColor={theme().bg}
          focusedBackgroundColor={theme().bg}
          selectionBg={theme().line}
          cursorColor={theme().accent}
          onContentChange={changed}
          onKeyDown={press}
        />
      </box>
    </box>
  );
}
