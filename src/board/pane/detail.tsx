import { type ScrollAcceleration, type ScrollBoxRenderable, type StyleDefinitionInput, SyntaxStyle } from "@opentui/core";
import { useRenderer } from "@opentui/solid";
import { type Accessor, createEffect, createMemo, Index, on, onCleanup, Show, useContext } from "solid-js";
import type { Form } from "../form/edit.ts";
import type { Button } from "../form/action.ts";
import type { Stop } from "../form/fields.ts";
import type { Section } from "./panes.ts";
import { Colors, Row } from "../rows.tsx";
import { markdownStyles, type Theme, type Token } from "../theme/theme.ts";

/**
 * The style of each part of a Markdown text: the Markdown colors of the theme, and the names that only the Markdown of OpenTUI gives, such as
 * the level of a heading and the markers that it hides, with more names of the highlights of fenced code. OpenTUI looks up a heading by
 * its level, and falls back only to `markup`, so each level gets the heading style, in the color `heading`. A header cell of a table takes
 * `markup.heading` in place of the style of its text, so it shows bold as GitHub shows it, and an italic in a header cell shows bold too.
 */
function stylesOf(theme: Theme, heading: Token): Record<string, StyleDefinitionInput> {
  const shared = markdownStyles(theme);
  const headings = { ...shared["markup.heading"], fg: theme[heading] };
  return {
    ...shared,
    "markup.heading": headings,
    ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((level) => [`markup.heading.${level}`, headings])),
    "markup.link.label": { fg: theme.accent },
    "markup.raw.block": { fg: theme.text },
    conceal: { fg: theme.faint },
    boolean: { fg: theme.warn },
    tag: { fg: theme.bad },
    attribute: { fg: theme.warn },
    variable: { fg: theme.text },
    property: { fg: theme.text },
    operator: { fg: theme.muted },
    punctuation: { fg: theme.muted },
  };
}

/** The wheel of the board scrolls the pane, so the wheel moves the scrollbox itself by no line, and a popup over the pane keeps the wheel for its form. */
const noOwnWheel: ScrollAcceleration = { tick: () => 0, reset: () => {} };

/** The text of a Markdown section, or undefined for a section of lines. */
const textOf = (section: Section) => (section.kind === "markdown" ? section.text : undefined);
/** The lines of a section of lines, or undefined for a Markdown section. */
const linesOf = (section: Section) => (section.kind === "markdown" ? undefined : section.lines);
/** The ID of the box of the block of the fields. */
const blockBox = (fields: Stop[]) => `fields:${fields.join("+")}`;
/** The ID of the box of a section of fields. */
const idOf = (section: Section) => (section.kind === "fields" ? { id: blockBox(section.fields) } : {});

/**
 * The detail pane: each section as rows or as Markdown, in a scrollbox that holds the scroll of the pane, from its top when it opens.
 * `ref` gives the scrollbox, which the keys and the wheel of the board scroll. `onPress` gets each click on a
 * row. `field` is the selected field or item of an Issue with its open field: after each change of either, the pane scrolls the least so that the block of the field shows, with its list and its reason. `visible` false hides the
 * pane and keeps its scroll, while the help or the editor takes its place. The style of the Markdown follows the theme of the board.
 */
export function DetailPane(props: { sections: Section[]; field: { name: Stop; open: Form | undefined } | undefined; visible: boolean; onPress: (button: Button | undefined) => void; ref: (pane: ScrollBoxRenderable) => void }) {
  let box: ScrollBoxRenderable | undefined;
  createEffect(
    on(
      () => props.field,
      (field) => {
        const block = props.sections.find((section) => section.kind === "fields" && field !== undefined && section.fields.includes(field.name));
        if (block?.kind === "fields") box?.scrollChildIntoView(blockBox(block.fields), { align: "nearest" });
      },
      { defer: true },
    ),
  );
  const renderer = useRenderer();
  const theme = useContext(Colors);
  // The texts of one pane have one color of their headings.
  const heading = createMemo(() => props.sections.find((section) => section.kind === "markdown")?.heading ?? "text");
  const style = createMemo(() => SyntaxStyle.fromStyles(stylesOf(theme(), heading()), renderer.nativeScene));
  // An effect runs after the Markdown takes the new style, so the style that it drew with goes only then.
  createEffect((old?: SyntaxStyle) => {
    old?.destroy();
    return style();
  });
  onCleanup(() => style().destroy());
  return (
    <scrollbox
      ref={(pane: ScrollBoxRenderable) => {
        box = pane;
        props.ref(pane);
      }}
      flexGrow={1} visible={props.visible} scrollAcceleration={noOwnWheel} verticalScrollbarOptions={{ visible: false }}>
      <Index each={props.sections}>
        {(section) => (
          <Show
            when={textOf(section())}
            fallback={
              <box {...idOf(section())} flexDirection="column" flexShrink={0}>
                <Index each={linesOf(section())}>{(line) => <Row line={line()} onPress={props.onPress} />}</Index>
              </box>
            }
          >
            {(text: Accessor<string>) => <markdown content={text()} syntaxStyle={style()} fg={theme().text} paddingLeft={2} paddingRight={1} />}
          </Show>
        )}
      </Index>
    </scrollbox>
  );
}
