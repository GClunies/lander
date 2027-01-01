import { expect, test } from "bun:test";
import { openUserDatabase } from "../../../src/core/database.ts";
import { landerTheme } from "../../../src/board/theme/theme.ts";
import { configureRepos, openScreen } from "../screen.ts";
import { scratchFolder } from "../../scratch.ts";

const cols = 100;
const rows = 50;
const trimmed = (l: string[]) => l.map((line) => line.trimEnd());

type Screen = Awaited<ReturnType<typeof openScreen>>;

/** A home folder with the Repo data and its Issue DATA-1, whose body is `body`. */
async function homeWith(body: string): Promise<string> {
  const home = scratchFolder("lander-home-");
  await configureRepos(home, { data: "rungs = []\n" });
  const db = openUserDatabase(home);
  db.run("INSERT INTO repo (id, name) VALUES (1, 'data')");
  db.run("INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (1, 1, 'linear', 'DATA', 'i1', 'DATA-1', 'Email the invoice', ?, 'https://linear.app/acme/issue/DATA-1', 'open')", [body]);
  db.close();
  return home;
}

/** Opens the detail pane of DATA-1 on the screen, the line under the owner, the Repo, and its group. */
async function openIssue(screen: Screen): Promise<void> {
  await screen.waitFor((l) => l.some((line) => line.includes("DATA-1")));
  screen.press("jjj\r");
  await screen.waitFor((l) => l[5]?.trimEnd() === "› Email the invoice");
}

test(
  "the detail pane renders the description of an Issue as Markdown in the colors of the theme, with no Markdown marker as typed",
  async () => {
    const body = [
      "## Send the invoice",
      "",
      "Email the **invoice** to each *customer*, as the [link](https://example.com) says.",
      "",
      "* Attach the PDF",
      "* Copy the billing contact",
      "",
      "1. Print it",
      "2. Mail it",
      "",
      "> Keep a copy.",
      "",
      "| Name | Due |",
      "| --- | --- |",
      "| Acme | May |",
      "",
      "```ts",
      "const sent = true;",
      "```",
    ].join("\n");
    await using screen = await openScreen(await homeWith(body), { cols, rows });
    await openIssue(screen);
    const frame = trimmed(await screen.waitFor((l) => l.some((line) => line.trimEnd() === "  const sent = true;")));
    const at = frame.indexOf("  Description");
    // The table fills the width of the pane, in two columns of 48 and 46 cells.
    const border = (left: string, cross: string, right: string) => `  ${left}${"─".repeat(48)}${cross}${"─".repeat(46)}${right}`;
    const cells = (name: string, due: string) => `  │${name.padEnd(48)}│${due.padEnd(46)}│`;
    expect(frame.slice(at, at + 21)).toEqual([
      "  Description",
      "  Send the invoice",
      "",
      "  Email the invoice to each customer, as the link (https://example.com) says.",
      "",
      "  - Attach the PDF",
      "  - Copy the billing contact",
      "",
      "  1. Print it",
      "  2. Mail it",
      "",
      "  │ Keep a copy.",
      "",
      border("┌", "┬", "┐"),
      cells("Name", "Due"),
      border("├", "┼", "┤"),
      cells("Acme", "May"),
      border("└", "┴", "┘"),
      "",
      "  const sent = true;",
      "",
    ]);
    // The heading of the section has the color accent of the built-in theme, a heading in the text has the color text, and the highlight of the fenced code gives its keyword the color bad.
    expect([screen.colorsAt(2, at).fg, screen.colorsAt(2, at + 1).fg]).toEqual([landerTheme.accent, landerTheme.text]);
    await screen.waitFor(() => screen.colorsAt(2, at + 19).fg === landerTheme.bad);
  },
  { timeout: 20_000 },
);

test(
  "j scrolls a detail pane with a body of 60 KB",
  async () => {
    const body = Array.from({ length: 1500 }, (_, at) => `## Part ${at}\n\nSome **text** with \`code\` ${at}.`).join("\n\n");
    expect(body.length).toBeGreaterThan(60_000);
    await using screen = await openScreen(await homeWith(body), { cols, rows });
    await openIssue(screen);
    await screen.waitFor((l) => l.some((line) => line.trimEnd() === "  Part 0"));
    // Each part is four lines: its heading, a blank line, its text, and a blank line.
    screen.press("j".repeat(400));
    await screen.waitFor((l) => l.some((line) => line.trimEnd() === "  Part 100"));
  },
  { timeout: 20_000 },
);
