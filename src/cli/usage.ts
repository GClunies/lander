import { type Change, editable, priorities, trackerWords } from "../core/sync/change.ts";

/** A flag of `lander issue edit` and `lander issue new`: the field and the kind of the change that it makes, and its value as the usage shows it. */
type ChangeFlag = { field: Change["field"]; kind: Change["kind"]; value: string };

/** The flags of a change of an Issue. Each one makes one write. */
export const changeFlags = {
  "--title": { field: "title", kind: "set", value: "<title>" },
  "--body-file": { field: "body", kind: "set", value: "<file>|-" },
  "--state": { field: "state", kind: "set", value: "open|closed" },
  "--status": { field: "status", kind: "set", value: "<status> [--status-project <GitHub Project>]" },
  "--add-label": { field: "labels", kind: "add", value: "<label>" },
  "--remove-label": { field: "labels", kind: "remove", value: "<label>" },
  "--add-project": { field: "projects", kind: "add", value: "<project>" },
  "--remove-project": { field: "projects", kind: "remove", value: "<project>" },
  "--project": { field: "projects", kind: "set", value: "<project>|none" },
  "--add-blocker": { field: "blockers", kind: "add", value: "<issue>" },
  "--remove-blocker": { field: "blockers", kind: "remove", value: "<issue>" },
  "--add-assignee": { field: "assignees", kind: "add", value: "<person>" },
  "--remove-assignee": { field: "assignees", kind: "remove", value: "<person>" },
  "--assignee": { field: "assignees", kind: "set", value: "<person>|none" },
  "--milestone": { field: "milestone", kind: "set", value: "<milestone>|none" },
  "--priority": { field: "priority", kind: "set", value: priorities.join("|") },
  "--estimate": { field: "estimate", kind: "set", value: "<estimate>|none" },
  "--due": { field: "due_date", kind: "set", value: "<YYYY-MM-DD>|none" },
  "--team": { field: "team", kind: "set", value: "<team>" },
} as const satisfies Record<string, ChangeFlag>;

export type ChangeFlagName = keyof typeof changeFlags;

/** The Trackers whose Issues take the change of the flag. */
export function trackersOf(flag: ChangeFlagName): (keyof typeof editable)[] {
  const { field, kind } = changeFlags[flag];
  return (["github", "linear"] as const).filter((tracker) => {
    const kinds: Partial<Record<Change["field"], readonly Change["kind"][]>> = editable[tracker];
    return kinds[field]?.includes(kind) === true;
  });
}

/** The line of the usage of each flag, with the Tracker that it is for when only one Tracker takes it. */
const flagLines = Object.entries(changeFlags).map(([flag, { value }]) => {
  const trackers = trackersOf(flag as ChangeFlagName);
  return `  ${flag} ${value}${trackers.length === 1 ? ` (${trackers.map((tracker) => trackerWords[tracker]).join("")})` : ""}`;
});

/** The line of the usage of `--yes` of a command that asks for a yes, for example of "A delete". */
const yesLine = (subject: string) => `  ${subject} asks for a yes on a terminal, and --yes skips the question. Off a terminal ${subject.toLowerCase()} needs --yes.`;

/** The forms of each command of the `lander` binary. */
const forms = {
  board: ["lander"],
  status: ["lander status"],
  landed: [
    "lander landed --from <YYYY-MM-DD> --to <YYYY-MM-DD> [--json]",
    "  Each done Issue and request from the start of --from up to the start of --to, in UTC, newest first, with its merge commit and the CI and QA of that commit. --json prints one JSON array.",
  ],
  guide: ["lander guide", "lander guide config"],
  doctor: ["lander doctor"],
  telemetry: ["lander telemetry", "lander telemetry status", "lander telemetry stop"],
  upgrade: ["lander upgrade"],
  start: ["lander start <issue>", 'lander start --repo <repo> "<text>"', "lander start --project <project>", "lander start --pr <PR>"],
  "follow-up": [
    "lander follow-up <issue> --title <title> --body-file <file>|- [--action start|create]",
    "  Adds what the agent leaves open. The body says what is open. The title names the proposed Issue. The default is create. Use --action start to propose starting an agent on the new Issue.",
  ],
  end: ["lander end <issue> [--yes]", yesLine("The end"), "lander end <issue>|<PR>, with the closing report on stdin", "  An agent at done ends itself so, with no --yes. Telemetry then removes its tab, its worktree, and its branch."],
  qa: ["lander qa report <issue> <rung> pass|fail, with the evidence on stdin"],
  merge: ["lander merge answer <PR> pr|repo|no"],
  metrics: ["lander metrics [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--repo <repo>] [--harness <harness>]", "  The dates are local days, and --to is part of the range. With no date, the range is the 7 days through today."],
  review: ["lander review <PR>"],
  issue: [
    "lander issue edit <issue> <change>...",
    "lander issue new --repo <repo> [--source <GitHub repository or Linear team>] --title <title> [<change>...]",
    "  where each <change> is one of these flags, and a flag that names a Tracker is only for its Issues:",
    ...flagLines,
    "  --status sets the status of the Issue. With --status-project it sets the Status of the Issue in that GitHub Project.",
    "  An add or a remove can repeat. lander issue new takes no --state, no --team, no --estimate, no remove, and no blocker.",
    "lander issue delete <issue> [--rewire | --keep-links] [--yes]",
    "  An Issue with links needs --rewire, which re-wires them first, or --keep-links, which leaves them to you.",
    yesLine("A delete"),
  ],
  project: [
    "lander project edit <project> [--summary <text>] [--body-file <file>|-]",
    "  Give one flag or both. For an empty text, GitHub keeps the summary and the body of a Project, and Linear keeps its body. An empty Linear summary clears it.",
    "lander project delete <project> [--move-to <project>|none | --keep-issues] [--yes]",
    "  A Project with Issues needs --move-to, which moves them first, or --keep-issues, which leaves them to you.",
    yesLine("A delete"),
  ],
};

/** The usage of one command, or of each command with no name. */
export function usageOf(command?: keyof typeof forms): string {
  const lines = command === undefined ? Object.values(forms).flat() : forms[command];
  return `Usage: ${lines.join("\n       ")}`;
}
