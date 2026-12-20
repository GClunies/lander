import { render, useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid";
import { type Accessor, createEffect, createMemo, createSignal, from, Index, onCleanup, Show } from "solid-js";
import { ConfigError } from "../core/config/field.ts";
import { followConfig } from "../core/config/load.ts";
import { nextStep } from "../core/config/next-step.ts";
import { changeSetting, readSettings, type Setting } from "../core/config/settings.ts";
import { watchDatabase } from "../core/database.ts";
import type { AgentRow } from "../core/agent.ts";
import { sayPromoteYes } from "../core/promote.ts";
import { readReviewQueue, skipPullRequest } from "../core/review-queue.ts";
import { readWrites } from "../core/sync/write.ts";
import { readIssueDetail, readAgentTexts, readWork } from "../core/work.ts";
import type { RexBlockId } from "../harness/contract.ts";
import type { Launched } from "../telemetry/launch.ts";
import type { TelemetryState, TelemetryWatch } from "../telemetry/process/background.ts";
import { type Contact, type Control, goToAgent, agentOf, permits, type PreparedStart, prepareAgent, type Target, watchAgents } from "../telemetry/agent.ts";
import { giveYes, startReview } from "../telemetry/review/agent.ts";
import { type PlanTarget, startPlan } from "../telemetry/plan.ts";
import { headerLines, type Line, line, textLine, wrapParts } from "./lines.ts";
import { columnsOf, itemLine, previewLines, spaced } from "./list.ts";
import { type Menu, pressMenu } from "./menu.ts";
import { issueLines, keyLines, projectLines, textsLines } from "./panes.ts";
import { Colors, Popup, Row } from "./rows.tsx";
import { bottomLines, bottomOf, edited, type Key, type Mode, nameOf, type Notice, popupOf, type PopupContent, popupRoom } from "./keys.ts";
import { followTheme } from "./theme/follow-theme.ts";
import { removeLibraryCopies } from "./library.ts";
import { askMerge } from "./merge.ts";
import { groupOf, issueAgentId, type Item, itemsOf, agentIdOf, reviewItems } from "./tree.ts";
import { boardWrites } from "./writes.ts";

/** One key of the board, with its action in the list, in the detail pane, and in the help. `?` lists each binding. */
type Binding = { keys: string[]; label: string; does: string; list?: () => void; detail?: () => void; help?: () => void };
/** What the board needs: the config file, the control of the agents, the ways to focus and to close a Rex tab, and the watch of telemetry, which the first frame does not wait for. */
type BoardProps = { configFile: string; control: Control; focus: (block: RexBlockId) => Promise<void>; close: (block: RexBlockId) => Promise<void>; telemetry: TelemetryWatch };

export function Board(props: BoardProps) {
  const renderer = useRenderer();
  const size = useTerminalDimensions();
  const { db } = props.control;
  // The agent of the user sets up and tunes config.toml while the board runs, and the board then uses the new config with no restart.
  const [control, setControl] = createSignal(props.control);
  const read = () => {
    const { config } = control();
    return {
      work: readWork(db, config),
      review: readReviewQueue(db, config.review_queue, config.repos),
      now: Date.now(),
    };
  };
  const [data, setData] = createSignal(read());
  const reload = () => setData(read());
  onCleanup(watchDatabase(db, reload));
  const telemetry = from<TelemetryState>(props.telemetry, { kind: "waiting" });
  const [notice, setNotice] = createSignal<Notice>();
  const fail = (error: Error) => setNotice({ text: error.message, color: "bad" });
  // With no config.toml, the empty list names the setup.
  const [configured, setConfigured] = createSignal(true);
  // The follow gives the config that it read last, so a config that is not the config of the control is a change. A change that fails
  // the check of the loader keeps the config before it, and its error shows one time. A read that fails shows its error, and the next
  // read reads the files again.
  const following = followConfig(props.configFile, fail);
  const readConfig = async () => {
    const [exists, configNow] = await Promise.all([Bun.file(props.configFile).exists(), following]);
    setConfigured(exists);
    const config = await configNow();
    if (config === control().config) return;
    setControl({ ...control(), config });
    reload();
  };
  readConfig().catch(fail);
  // The board cannot see the screen of its terminal, so it draws its full frame again on each tick and when its pane gets the focus.
  // A resize that ends at the size it started from makes OpenTUI write each cell. The size comes from the terminal, so a real resize
  // that waits keeps its size. A stdout with no size has no resize, and OpenTUI then uses the size of the renderer, as this does.
  const repaint = () => {
    const { columns = renderer.terminalWidth, rows = renderer.terminalHeight } = process.stdout;
    renderer.requestResize(columns, rows + 1);
    renderer.requestResize(columns, rows);
  };
  renderer.on("focus", repaint);
  onCleanup(() => renderer.off("focus", repaint));
  // The header tells how long ago the board read the database, so the time moves on with no read. The same tick reads the config.
  const [clock, setClock] = createSignal(Date.now());
  const tick = setInterval(() => {
    setClock(Date.now());
    readConfig().catch(fail);
    repaint();
  }, 15_000);
  onCleanup(() => clearInterval(tick));
  const theme = followTheme(() => control().config.theme);
  const header = () => headerLines(data().work, telemetry(), props.control.home, { at: data().now, now: clock() }, size().width);
  // The contact of each agent that runs, from the status of its harness. A resume gives an agent a new tab, so its watch starts again.
  const [contacts, setContacts] = createSignal<ReadonlyMap<number, Contact>>(new Map());
  const watches = watchAgents(props.control.adapterFor, () => setContacts(watches.contacts()), fail);
  createEffect(() => {
    watches.update(data().work.agents);
    setContacts(watches.contacts());
  });
  onCleanup(() => watches.stop());
  // The lines whose start runs, by the ID of the line.
  const [starting, setStarting] = createSignal<ReadonlySet<string>>(new Set());
  const startEnded = (id: string) => setStarting(new Set([...starting()].filter((other) => other !== id)));

  const [mode, setMode] = createSignal<Mode>({ kind: "list" });
  const [closed, setClosed] = createSignal<ReadonlySet<string>>(new Set());
  const [filter, setFilter] = createSignal("");
  const [done, setDone] = createSignal(false);
  const [selectedId, setSelectedId] = createSignal("");
  // The lines that the wheel moved the list away from the view that follows the selection.
  const [scrolled, setScrolled] = createSignal(0);

  const items = createMemo(() => {
    const view = { closed: closed(), filter: filter(), done: done() };
    return [...reviewItems(data().review, view), ...itemsOf(data().work, view)];
  });
  // A selected line that leaves the list gives the selection to the line at its place.
  const index = createMemo<number>((last) => {
    const found = items().findIndex((item) => item.id === selectedId());
    return found >= 0 ? found : Math.max(0, Math.min(last, items().length - 1));
  }, 0);
  const detail = createMemo((): Line[] => {
    const pane = mode();
    const shown = "under" in pane ? pane.under : pane;
    if (shown.kind !== "detail") return [];
    const { work, now } = data();
    if (shown.target.kind === "project") return projectLines(shown.target.id, work, size().width);
    if (shown.target.kind === "texts") return textsLines(shown.target.id, readAgentTexts(db, shown.target.id), now, size().width);
    const issue = work.issues.find((i) => i.id === shown.target.id);
    if (issue === undefined) return [];
    const agentId = issueAgentId(issue);
    return issueLines(issue, work, readIssueDetail(db, issue.id), readWrites(db, { issue: issue.id }), agentId === null ? undefined : contacts().get(agentId), now, size().width);
  });

  const selected = () => items()[index()];
  const quit = () => renderer.destroy();
  const room = () => popupRoom(size().width, popupHeight());
  const writes = boardWrites({ db, renderer, repos: () => control().config.repos, work: () => data().work, selected, mode, setMode, notify: setNotice, reload, telemetry, room });
  /** The agent of the selected line, if it runs. */
  const selectedAgent = () => {
    const item = selected();
    const agentId = item === undefined ? null : agentIdOf(item);
    return data().work.agents.find((row) => row.id === agentId);
  };
  /** Reads the rows of a start when its tab opens, and again when its harness gives the session, or shows the reason when it gives none. */
  const watchStart = ({ session }: Launched) => {
    reload();
    session.then(reload, (error: Error) => {
      fail(error);
      reload();
    });
  };
  /** Shows a start in place of the keys when its tab opens, and watches its session. */
  const started = (text: (id: number) => string) => (launched: Launched) => {
    setNotice({ text: text(launched.id) });
    watchStart(launched);
  };
  /** Starts the review of the PR of the review queue in a new session in a new tab, and closes the tab of the review before it. */
  const review = (item: Extract<Item, { kind: "review" }>) => {
    if (item.agent !== undefined || starting().has(item.id)) return;
    const name = `${item.pr.github_repo}#${item.pr.number}`;
    setStarting(new Set([...starting(), item.id]));
    setNotice({ text: `Starting the review of ${name}…`, color: "muted" });
    startReview(control(), item.pr, { kind: "queue", close: props.close })
      .then((start) => (start.kind === "started" ? started((id) => `Agent ${id} reviews ${name}.`)(start.launched) : goTo(start.row)), fail)
      .finally(() => {
        startEnded(item.id);
        reload();
      });
  };
  /** Skips the PR of the review queue, so the next PR loads and the skipped PR goes to the end of the queue, or ends a review by hand and closes its tab. */
  const skip = () => {
    const item = selected();
    if (item?.kind !== "review" && item?.kind !== "hand") return;
    const name = `${item.pr.github_repo}#${item.pr.number}`;
    skipPullRequest(db, item.pr, Date.now());
    if (item.kind === "hand") props.close(agentOf(item.agent).block).catch(fail);
    setNotice({ text: item.kind === "hand" ? `Ended the review of ${name}.` : `Skipped ${name}. It goes to the end of the review queue.`, color: "muted" });
    reload();
  };
  /** Gives the yes of the user to the draft review, while the review agent works or is idle, so the agent posts it. */
  const approveDraft = () => {
    const item = selected();
    if ((item?.kind !== "review" && item?.kind !== "hand") || item.agent === undefined) return;
    const name = `${item.pr.github_repo}#${item.pr.number}`;
    if (!permits(contacts().get(item.agent.id))) {
      setNotice({ text: "Lander gives the yes only while the review agent works or is idle. Press t to go to its tab.", color: "bad" });
      return;
    }
    giveYes(control(), item.pr, item.agent).then(
      (given) => setNotice({ text: given ? `The review agent posts the review of ${name}.` : `post_review is "auto", so the review agent posts the review of ${name} by itself.` }),
      fail,
    );
  };
  /** Runs the start of the line `id`, and shows the result in place of the keys. `name` names the target. */
  const launch = (id: string, name: string, prepared: PreparedStart) => {
    setStarting(new Set([...starting(), id]));
    setNotice({ text: `Starting an agent for ${name}…`, color: "muted" });
    prepared
      .start()
      .then(started((id) => `Agent ${id} runs for ${name}.`), fail)
      .finally(() => startEnded(id));
  };
  /** What a plan agent of the line plans, with its name for the notice: the Issue, or the Project in the Repo of its group. */
  const planOf = (item: Item | undefined): { target: PlanTarget; name: string } | undefined => {
    if (item?.kind === "issue") return { target: { reference: item.issue.url }, name: item.issue.key };
    if (item?.kind !== "project") return undefined;
    const project = data().work.projects.find((p) => p.id === item.projectId);
    return project === undefined ? undefined : { target: { reference: project.url, repo: item.repo }, name: project.title };
  };
  /** Starts a plan agent for the selected Issue or Project. A start that fails gives its reason in place of the keys. */
  const plan = () => {
    const item = selected();
    const planned = planOf(item);
    if (item === undefined || planned === undefined || starting().has(item.id)) return;
    setStarting(new Set([...starting(), item.id]));
    setNotice({ text: `Starting a plan agent for ${planned.name}…`, color: "muted" });
    startPlan(control(), planned.target)
      .then(started((id) => `Plan agent ${id} runs for ${planned.name}.`), fail)
      .finally(() => startEnded(item.id));
  };
  /** What `shift+enter` starts on the line, with its name for the notice: an Issue with no agent, or the Project in the Repo of its group. */
  const startOf = (item: Item): { name: string; target: Target } | undefined => {
    if (item.kind === "issue") return item.issue.agent_id === null ? { name: item.issue.key, target: { kind: "issue", reference: item.issue.url } } : undefined;
    if (item.kind !== "project") return undefined;
    const project = data().work.projects.find(({ id }) => id === item.projectId);
    return project === undefined ? undefined : { name: item.title, target: { kind: "project", reference: project.url, repo: item.repo } };
  };
  /** Starts an agent for the selected Issue with no agent, or for the selected Project, after a yes when the start has a question. */
  const start = () => {
    const item = selected();
    if (item?.kind === "review") return review(item);
    const chosen = item === undefined ? undefined : startOf(item);
    if (item === undefined || chosen === undefined || starting().has(item.id)) return;
    prepareAgent(control(), chosen.target, "manual").then((prepared) => {
      if (prepared.question === undefined) launch(item.id, chosen.name, prepared);
      else setMode({ kind: "question", under: { kind: "list" }, text: prepared.question, answers: [{ key: "y", label: "yes", does: () => launch(item.id, chosen.name, prepared) }], other: "no" });
    }, fail);
  };
  /** Moves the focus to the tab of the agent. The last contact of its watch tells if the agent is lost, so the key waits for no status. */
  const goTo = (row: AgentRow) => {
    const lost = contacts().get(row.id)?.kind === "lost";
    if (lost) setNotice({ text: `Resuming agent ${row.id}…`, color: "muted" });
    goToAgent(control(), row, lost, props.focus)
      .then(() => {
        if (lost) setNotice(undefined);
      }, fail)
      .finally(() => {
        // The resume writes the row with the connection of the board, and the watch of the database sees only the commits of other connections.
        if (lost) reload();
      });
  };
  const goToTab = () => {
    const row = selectedAgent();
    if (row !== undefined) goTo(row);
  };
  /** The Issue or the request of the selected line, with its stage and its agent. */
  const selectedWork = () => {
    const item = selected();
    if (item?.kind === "issue") return item.issue;
    return item?.kind === "request" ? item.request : undefined;
  };
  /** Asks whether the mergeable PR of the selected line auto-merges, when its Repo asks, over the list or the detail pane. Telemetry tells the agent after a yes. */
  const merge = () => {
    const under = mode();
    if (!("under" in under)) askMerge({ db, config: () => control().config, setMode, notify: setNotice, reload }, selectedWork()?.stage, under);
  };
  /** Writes the yes of the user to the promotion to prod of the selected line, when its Repo asks for the yes on the board. Telemetry then tells the agent. */
  const promote = () => {
    const work = selectedWork();
    const rung = work === undefined ? undefined : sayPromoteYes(db, control().config, work.stage, Date.now());
    setNotice(rung === undefined ? { text: "The selected line waits for no yes to promote.", color: "muted" } : { text: `You said yes to the promotion to ${rung}.` });
    reload();
  };
  const showTexts = () => {
    const agentId = selectedWork()?.agent_id;
    if (agentId === undefined || agentId === null) setNotice({ text: "The selected line has no agent.", color: "muted" });
    else setMode({ kind: "detail", target: { kind: "texts", id: agentId }, offset: 0 });
  };
  /** Selects the line `id` for the user, so the list follows the selection again. */
  const select = (id: string) => {
    setSelectedId(id);
    setScrolled(0);
  };
  const move = (delta: number) => {
    const next = items()[Math.max(0, Math.min(items().length - 1, index() + delta))];
    if (next !== undefined) select(next.id);
  };
  const closeGroup = () => {
    const item = selected();
    if (item === undefined) return;
    const id = item.kind === "issue" ? groupOf(item.issue) : item.kind === "create" ? `repo:${item.write.repo_id}` : item.id;
    setClosed(new Set([...closed(), id]));
    select(id);
  };
  const openGroup = () => {
    const item = selected();
    if (item !== undefined && item.kind !== "issue" && item.kind !== "create") setClosed(new Set([...closed()].filter((id) => id !== item.id)));
  };
  /** Closes or opens the selected Repo, or opens the selected Project or Issue in the detail pane. */
  const enter = () => {
    const item = selected();
    if (item?.kind === "repo") (item.open ? closeGroup : openGroup)();
    if (item?.kind === "issue") setMode({ kind: "detail", target: { kind: "issue", id: item.issue.id }, offset: 0 });
    if (item?.kind === "project" && item.projectId !== null) setMode({ kind: "detail", target: { kind: "project", id: item.projectId }, offset: 0 });
  };
  const scroll = (delta: number) => {
    const pane = mode();
    if (pane.kind !== "detail" && pane.kind !== "help") return;
    const length = pane.kind === "detail" ? detail().length : helpLines().length;
    setMode({ ...pane, offset: Math.max(0, Math.min(length - height(), pane.offset + delta)) });
  };
  /** Scrolls the list with no move of the selection, or else the text of a form, the detail pane, or the help, by `delta` lines. */
  const wheel = (delta: number) => {
    const pane = mode();
    if (pane.kind === "list" || pane.kind === "filter") setScrolled(Math.max(0, Math.min(rows().length - height(), top() + delta)) - follow());
    else if (pane.kind === "form") writes.scroll(pane, delta);
    else scroll(delta);
  };
  /** Selects the line `at` of the shown list, and does what enter does on it. In the filter, the click keeps the filter as enter does. */
  const click = (at: number) => {
    const pane = mode();
    const item = rows()[top() + at];
    if ((pane.kind !== "list" && pane.kind !== "filter") || item === undefined) return;
    select(item.id);
    setMode({ kind: "list" });
    enter();
  };
  const help = () => {
    const pane = mode();
    if (!("under" in pane)) setMode({ kind: "help", under: pane, offset: 0 });
  };
  const showMenu = (menu: Menu) => {
    const pane = mode();
    if (pane.kind === "config") setMode({ ...pane, menu });
  };
  const openMenu = () => {
    const under = mode();
    if ("under" in under) return;
    const empty: Menu = { settings: [], index: 0, change: undefined, error: "" };
    readSettings(props.configFile).then(
      (settings) => setMode({ kind: "config", under, menu: { ...empty, settings } }),
      (error: unknown) => {
        if (!(error instanceof ConfigError)) throw error;
        setMode({ kind: "config", under, menu: { ...empty, error: error.message } });
      },
    );
  };
  const save = (menu: Menu, setting: Setting, text: string) => {
    changeSetting(props.configFile, setting, text).then(
      (settings) => showMenu({ ...menu, settings, change: undefined, error: "" }),
      (error: unknown) => {
        if (!(error instanceof ConfigError)) throw error;
        showMenu({ ...menu, error: error.message });
      },
    );
  };

  const bindings: Binding[] = [
    { keys: ["j", "down"], label: "j ↓", does: "move down, or scroll the detail pane or the help down", list: () => move(1), detail: () => scroll(1), help: () => scroll(1) },
    { keys: ["k", "up"], label: "k ↑", does: "move up, or scroll the detail pane or the help up", list: () => move(-1), detail: () => scroll(-1), help: () => scroll(-1) },
    { keys: ["h", "left"], label: "h ←", does: "close the group of the selected line", list: closeGroup },
    { keys: ["l", "right"], label: "l →", does: "open the selected group", list: openGroup },
    { keys: ["return"], label: "enter", does: "open or close the selected Repo, or open the selected Project or Issue in the detail pane", list: enter },
    { keys: ["escape"], label: "esc", does: "close the detail pane, or clear the filter", list: () => setFilter(""), detail: () => setMode({ kind: "list" }) },
    { keys: ["/"], label: "/", does: "filter the Issues by ID and title. enter keeps the filter, esc clears it", list: () => setMode({ kind: "filter" }) },
    { keys: ["d"], label: "d", does: "show or hide the done Issues", list: () => setDone(!done()) },
    { keys: ["R"], label: "R", does: "read the database again", list: reload, detail: reload },
    { keys: [","], label: ",", does: "open the config menu, to change the settings of config.toml", list: openMenu, detail: openMenu },
    { keys: ["?"], label: "?", does: "show all keys", list: help, detail: help },
    { keys: ["q"], label: "q", does: "quit", list: quit, detail: quit, help: quit },
    { keys: ["shift+return"], label: "⇧enter", does: "start an agent for the selected Issue or Project, or the review of the PR of the review queue", list: start },
    { keys: ["p"], label: "p", does: "start a plan agent for the selected Issue or Project", list: plan },
    { keys: ["t"], label: "t", does: "go to the Rex tab of the agent, and resume a lost agent first", list: goToTab },
    { keys: ["s"], label: "s", does: "skip the PR of the review queue and load the next PR, or end a review by hand and close its tab", list: skip },
    { keys: ["y"], label: "y", does: "say yes to the draft review, or to the promotion to prod when its Repo asks for the yes", list: () => (selected()?.kind === "review" || selected()?.kind === "hand" ? approveDraft() : promote()) },
    { keys: ["m"], label: "m", does: 'say yes or no to an auto-merge. Each Repo asks by default: see merge in config.toml', list: merge, detail: merge },
    { keys: ["w"], label: "w", does: "show the last texts that the agent of the selected line wrote", list: showTexts },
    { keys: ["e"], label: "e", does: "edit a field of the selected Issue in its Tracker", list: writes.edit, detail: writes.edit },
    { keys: ["n"], label: "n", does: "create an Issue in the selected Repo or Project", list: writes.create },
    { keys: ["x"], label: "x", does: "delete the selected Issue or Project in its Tracker, after a prompt", list: writes.remove, detail: writes.remove },
    { keys: [], label: "wheel", does: "scroll the list, the detail pane, the help, or the text of a popup" },
    { keys: [], label: "click", does: "select a line, and do what enter does on it" },
  ];
  const helpLines = () => keyLines(bindings, size().width);

  const typeFilter = (key: Key) => {
    if (key.name === "return" || key.name === "escape") {
      if (key.name === "escape") setFilter("");
      setMode({ kind: "list" });
    } else {
      setFilter(edited(filter(), key));
    }
  };
  const typeMenu = (pane: Extract<Mode, { kind: "config" }>, key: Key) => {
    const press = pressMenu(pane.menu, nameOf(key), (text) => edited(text, key));
    if (press.kind === "close") setMode(pane.under);
    if (press.kind === "menu") showMenu(press.menu);
    if (press.kind === "save") save(pane.menu, press.setting, press.text);
  };

  useKeyboard((key) => {
    setNotice(undefined);
    const pane = mode();
    if (pane.kind === "filter") typeFilter(key);
    else if (pane.kind === "config") typeMenu(pane, key);
    else if (pane.kind === "form") writes.press(pane, key);
    else if (pane.kind === "question") {
      setMode(pane.under);
      // A key with ctrl or meta is another key, so a chord such as ctrl+n closes the question with no answer.
      if (!key.ctrl && !key.meta) pane.answers.find((answer) => answer.key === nameOf(key))?.does();
    }
    else {
      const action = bindings.find((binding) => binding.keys.includes(nameOf(key)))?.[pane.kind];
      if (action !== undefined) action();
      else if (pane.kind === "help") setMode(pane.under);
    }
  });

  const body = (): Line[] => {
    const width = size().width;
    const current = mode();
    if (current.kind === "help") return helpLines().slice(current.offset, current.offset + height());
    const pane = "under" in current ? current.under : current;
    if (pane.kind === "detail") return detail().slice(pane.offset, pane.offset + height());
    if (filter() !== "" && items().length === 0) return [textLine("  No Issue matches the filter.", width, "muted")];
    if (items().length === 0) {
      const hint = configured() ? [] : [line([{ text: "   " }, { text: "New here? ", color: "muted" }, { text: "Ask your agent to set up Lander.", color: "accent" }], width)];
      return [textLine("  No Repos yet.", width, "muted"), ...hint];
    }
    const columns = columnsOf(items(), contacts(), width);
    const chosen = selected();
    return rows()
      .slice(top(), top() + height())
      .map((item) => (item === undefined ? line([], width) : itemLine(item, contacts(), columns, data().now, width, item === chosen)));
  };


  /** The next setup step, pinned above the rule while the help shows, so that it shows at any place of the scroll. */
  const tip = (): Line[] => {
    const step = mode().kind === "help" ? nextStep(control().config) : undefined;
    if (step === undefined) return [];
    const parts = [{ text: "Next:", color: "accent" as const, bold: true }, { text: ` ${step.text}. ` }, { text: step.ask, color: "muted" as const }];
    return wrapParts(parts, size().width - 2).map((shown) => line([{ text: " " }, ...shown], size().width));
  };
  /** The last lines of the board: the tip of the help, then the rule with the notice or the keys. */
  const bottom = createMemo((): Line[] => [
    ...tip(),
    ...bottomLines(bottomOf({ mode: mode(), notice: notice(), filter: filter(), done: done(), selected: selected()?.kind }), size().width),
  ]);
  /** The preview of the selected line right above the rule, while the list shows and keeps at least as many lines as the preview. */
  const preview = createMemo((): Line[] => {
    const pane = mode();
    const shown = "under" in pane ? pane.under : pane;
    const item = selected();
    if (pane.kind === "help" || shown.kind === "detail" || item === undefined) return [];
    const lines = previewLines(item, data().work, contacts(), size().width);
    // A blank line keeps the preview apart from the selected line when the list fills its room.
    return size().height - header().length - bottom().length >= 2 * lines.length + 1 ? [line([], size().width), ...lines] : [];
  });

  // The list scrolls over its lines with the blank lines between the Repos, so the selected line stays in its room.
  const rows = createMemo(() => spaced(items()));
  const at = () => rows().indexOf(items()[index()]);
  const height = () => Math.max(1, size().height - header().length - preview().length - bottom().length);
  /** The lines of the popup and its border, between the header and the rule. */
  const popupHeight = () => size().height - header().length - bottom().length;
  const follow = createMemo<number>((last) => {
    const shown = Math.min(Math.max(last, at() - height() + 1), at());
    return Math.max(0, Math.min(shown, rows().length - height()));
  }, 0);
  const top = () => Math.max(0, Math.min(follow() + scrolled(), rows().length - height()));

  return (
    <Colors.Provider value={theme}>
      <box
        flexDirection="column"
        width="100%"
        height="100%"
        backgroundColor={theme().bg}
        onMouseScroll={({ scroll }) => {
          if (scroll?.direction === "up" || scroll?.direction === "down") wheel(scroll.direction === "up" ? -scroll.delta : scroll.delta);
        }}
      >
        <Index each={header()}>{(line) => <Row line={line()} />}</Index>
        <box flexDirection="column" flexGrow={1}>
          <Index each={body()}>{(line, at) => <Row line={line()} onPress={() => click(at)} />}</Index>
        </box>
        <Index each={[...preview(), ...bottom()]}>{(line) => <Row line={line()} />}</Index>
        <Show when={popupOf(mode())}>{(shown: Accessor<PopupContent>) => <Popup content={shown()} top={header().length} height={popupHeight()} />}</Show>
      </box>
    </Colors.Provider>
  );
}

/** Draws the board from the rows of the database, and draws it again after each change of the rows. */
export function openBoard(props: BoardProps): Promise<void> {
  removeLibraryCopies();
  return render(() => <Board {...props} />);
}