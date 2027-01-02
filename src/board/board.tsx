import type { ScrollBoxRenderable } from "@opentui/core";
import { render, useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid";
import { type Accessor, createEffect, createMemo, createSignal, from, Index, onCleanup, Show } from "solid-js";
import { followConfig } from "../core/config/load.ts";
import { nextStep } from "../core/config/next-step.ts";
import { watchDatabase } from "../core/database.ts";
import type { AgentRow } from "../core/agent.ts";
import { sayPromoteYes } from "../core/promote.ts";
import { readReviewQueue } from "../core/review-queue.ts";
import { readDraftWrites } from "../core/sync/draft.ts";
import { readIssueValues } from "../core/sync/values.ts";
import { readIssueDetail, readWork } from "../core/work.ts";
import type { RexBlockId } from "../harness/contract.ts";
import { prepareEnd } from "../telemetry/end.ts";
import type { Launched } from "../telemetry/launch/launch.ts";
import type { TelemetryState, TelemetryWatch } from "../telemetry/process/background.ts";
import { type Contact, type Control, goToAgent, type PreparedStart, prepareAgent, watchAgents } from "../telemetry/agent.ts";
import { agentInputsOf, agentStatesOf, alertBody, type Line, line, textLine, wrapParts } from "./lines.ts";
import { headerLines } from "./header/header.ts";
import { columnsOf, itemLine, previewLines, shownRows, spaced } from "./list.ts";
import { boardColumns } from "./config/columns.ts";
import { boardMenu } from "./config/menu.ts";
import { DetailPane } from "./pane/detail.tsx";
import { detailSections, keyLines } from "./pane/panes.ts";
import { Colors, Popup, Row } from "./rows.tsx";
import { Editor } from "./editor/editor.tsx";
import { draftTags } from "./form/draft.ts";
import { answerOf, bottomLines, bottomOf, edited, detailOf, type Key, type Mode, nameOf, type Notice, paneOf, placeOf, popupOf, type PopupContent, popupRoom } from "./keys.ts";
import { followTheme } from "./theme/follow-theme.ts";
import { removeLibraryCopies } from "./library.ts";
import { NewerFrame, upgradeKey } from "./header/newer.tsx";
import { boardReviews } from "./review.ts";
import { groupOf, itemsOf, agentIdOf, type Opened, openedOf, reviewItems, startOf } from "./tree.ts";
import { boardWrites, type StartHooks } from "./writes.ts";

/** One key of the board, with its action in the list, in the detail pane, and in the help. `?` lists each binding. */
type Binding = { keys: string[]; label: string; does: string; list?: () => void; detail?: () => void; help?: () => void };
/** What the board needs: the config file, the control of the agents, the ways to focus and to close a Rex tab, and the watch of telemetry, which the first frame does not wait for. */
type BoardProps = { configFile: string; control: Control; focus: (block: RexBlockId) => Promise<void>; close: (block: RexBlockId) => Promise<void>; telemetry: TelemetryWatch };

/** The board on a database whose version this build knows. `onNewer` runs when another build migrates the database to a newer version. */
function CurrentBoard(props: BoardProps & { onNewer: () => void }) {
  const renderer = useRenderer();
  const size = useTerminalDimensions();
  const { db } = props.control;
  const [control, setControl] = createSignal(props.control);
  const read = () => {
    const { config } = control();
    return { work: readWork(db, config), review: readReviewQueue(db, config.review_queue, config.repos), drafts: draftTags(readDraftWrites(db)), now: Date.now() };
  };
  const [data, setData] = createSignal(read());
  // A late callback must not read a database that a newer build has migrated.
  let open = true;
  onCleanup(() => (open = false));
  const reload = () => {
    if (open) setData(read());
  };
  onCleanup(watchDatabase(db, reload, props.onNewer));
  const telemetry = from<TelemetryState>((set) => props.telemetry(set, ({ title, message }) => void renderer.triggerNotification(alertBody(title, message), title)), { kind: "waiting" });
  const [notice, setNotice] = createSignal<Notice>();
  const fail = (error: Error) => setNotice({ text: error.message, color: "bad" });
  // With no config.toml, the empty list names the setup.
  const [configured, setConfigured] = createSignal(true);
  // The loader keeps the last valid config, so only a new object needs a reload.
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
  // Resizing back to the terminal's current size makes OpenTUI repaint every cell without losing a pending resize.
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
  const upgrade = upgradeKey(telemetry, renderer);
  const header = () => headerLines(data().work, telemetry(), props.control.home, { at: data().now, now: clock() }, size(), upgrade.state());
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
  const [folded, setFolded] = createSignal<ReadonlySet<string>>(new Set());
  const [filter, setFilter] = createSignal("");
  const [closed, setClosed] = createSignal(false);
  const [selectedId, setSelectedId] = createSignal("");
  // The line at the top of the list that the user last saw. The list moves from it only as far as the selected line needs to show.
  const [seenTop, setSeenTop] = createSignal(0);

  const items = createMemo(() => {
    const view = { folded: folded(), filter: filter(), closed: closed() };
    return [...reviewItems(data().review, view), ...itemsOf(data().work, view)];
  });
  const inputs = createMemo(() => agentInputsOf(data().work, contacts(), control().config, telemetry()));
  const states = createMemo(() => agentStatesOf(items(), inputs()));
  // A selected line that leaves the list gives the selection to the line at its place.
  const index = createMemo<number>((last) => {
    const found = items().findIndex((item) => item.id === selectedId());
    return found >= 0 ? found : Math.max(0, Math.min(last, items().length - 1));
  }, 0);
  const place = createMemo(() => placeOf(mode()));
  // The detail pane stays mounted while the help or the editor takes its place, so it keeps its scroll. A plain accessor and no memo, so
  // the pane reads its rows again at each change of the mode, also back to the same pane, and a draft that a form or the editor stores shows in it.
  const shownDetail = () => detailOf(mode());
  // The selected field or item of the detail pane of an Issue, with its open field. The help, a question, and the editor over the pane keep both.
  const field = createMemo(
    () => {
      const current = mode();
      const pane = detailOf(current);
      return pane?.target.kind === "issue" ? { name: pane.target.field, open: current.kind === "field" ? current.form : undefined } : undefined;
    },
    undefined,
    { equals: (a, b) => a?.name === b?.name && a?.open === b?.open },
  );
  const detail = createMemo(() => {
    const shown = shownDetail();
    return shown === undefined ? [] : detailSections({ db, config: control().config, work: data().work, inputs: inputs(), now: data().now, followUp: writes.followUpLive() }, shown.target, field()?.open, writes.unfolded(), { width: size().width, height: popupHeight() });
  });

  const selected = () => items()[index()];
  const quit = () => renderer.destroy();
  const room = () => popupRoom(size().width, popupHeight());
  const writes = boardWrites({ db, config: () => control().config, work: () => data().work, selected, mode, setMode, notify: setNotice, reload, telemetry, room, startIssue });
  /** The agent of the selected line, if it runs. */
  const selectedAgent = () => {
    const item = selected();
    const agentId = item === undefined ? null : agentIdOf(item);
    return data().work.agents.find((row) => row.id === agentId);
  };
  /** Show the tab at once and read again when the harness gives its session or fails. */
  const started = (text: (id: number) => string, onFail?: StartHooks["onFail"]) => ({ id, session }: Launched) => {
    setNotice({ text: text(id) });
    reload();
    session.then(reload, onFail ?? ((error: Error) => {
      fail(error);
      reload();
    }));
  };
  const reviews = boardReviews({ db, control, selected, starting, setStarting, notify: setNotice, fail, reload, started, goTo: (row) => goTo(row), close: props.close });
  const [queuedQuestions, setQueuedQuestions] = createSignal<{ text: string; yes: () => void }[]>([]);
  createEffect(() => {
    const [question, ...rest] = queuedQuestions();
    const under = mode();
    if (!open || !question || (under.kind !== "list" && under.kind !== "detail")) return;
    setQueuedQuestions(rest);
    setMode({ kind: "question", under, text: question.text, answers: [{ key: "y", label: "yes", does: question.yes }], other: "no" });
  });
  const startTarget = (chosen: ReturnType<typeof startOf>, hooks?: StartHooks) => {
    if (chosen === undefined || starting().has(chosen.id)) return hooks?.onEnd();
    const { id, name, target } = chosen;
    const onFail = hooks?.onFail ?? fail;
    const launch = (prepared: PreparedStart) => {
      setStarting(new Set([...starting(), id]));
      setNotice({ text: `Starting an agent for ${name}…`, color: "muted" });
      prepared.start().then(started((agent) => `Agent ${agent} runs for ${name}.`, hooks?.onFail), onFail).finally(() => {
        startEnded(id);
        hooks?.onEnd();
      });
    };
    prepareAgent(control(), target).then((prepared) => {
      if (!open) return hooks?.onEnd();
      if (prepared.question === undefined) return launch(prepared);
      hooks?.onEnd();
      const yes = () => {
        hooks?.onStart();
        launch(prepared);
      };
      setQueuedQuestions([...queuedQuestions(), { text: prepared.question, yes }]);
    }, (error: Error) => {
      hooks?.onEnd();
      onFail(error);
    });
  };
  const start = (opened: Opened | undefined) => startTarget(opened === undefined ? undefined : startOf(data().work, opened));
  function startIssue(issueId: number, hooks: StartHooks) {
    const { issues, closed } = data().work;
    const closedIssue = closed.find(({ id }) => id === issueId);
    if (closedIssue) {
      hooks.onEnd();
      return hooks.onFail(new Error(`The Issue ${closedIssue.key} is closed, so Lander started no agent.`));
    }
    const issue = issues.find(({ id }) => id === issueId);
    const name = issue?.key ?? readIssueValues(db, issueId).key;
    const reference = issue?.url ?? readIssueDetail(db, control().config, issueId).url;
    startTarget({ id: `issue:${issueId}`, name, target: { kind: "issue", reference } }, hooks);
  }
  const startSelected = () => {
    const item = selected();
    if (item?.kind === "review") reviews.start(item);
    else start(openedOf(item));
  };
  const startShown = () => {
    const pane = mode();
    if (pane.kind === "detail" && pane.target.kind !== "texts") start(pane.target);
  };
  /** Moves the focus to the tab of the agent. The last contact of its watch tells if the agent is lost, so the key waits for no status. */
  const goTo = (row: AgentRow) => {
    const lost = contacts().get(row.id)?.kind === "lost";
    if (lost && row.session !== null) setNotice({ text: `Resuming agent ${row.id}…`, color: "muted" });
    goToAgent(control(), row, lost, props)
      .then((arrival) => {
        if (arrival.kind === "removed") setNotice({ text: arrival.text, color: "muted" });
        else if (lost) setNotice(undefined);
      }, fail)
      .finally(() => {
        // The resume or the removal writes the rows with the connection of the board, and the watch of the database sees only the commits of other connections.
        if (lost) reload();
      });
  };
  /** The agent of the Issue of the detail pane, if it runs. */
  const paneAgent = () => {
    const pane = mode();
    const issue = pane.kind === "detail" && pane.target.kind === "issue" ? data().work.issues.find(({ id }) => id === pane.target.id) : undefined;
    return data().work.agents.find((row) => row.id === issue?.agent_id);
  };
  const goToTab = (row: AgentRow | undefined) => row !== undefined && goTo(row);
  /** The Issue or the request of the selected line, with its stage and its agent. */
  const selectedWork = () => {
    const item = selected();
    if (item?.kind === "issue") return item.issue;
    return item?.kind === "request" ? item.request : undefined;
  };
  /** Writes the yes of the user to the promotion to prod of the selected line, when its Repo asks for the yes on the board. Telemetry then tells the agent. */
  const promote = () => {
    const stage = selectedWork()?.stage ?? null;
    const rung = stage === null ? undefined : sayPromoteYes(db, control().config, stage, Date.now());
    setNotice(rung === undefined ? { text: "The selected line waits for no yes to promote.", color: "muted" } : { text: `You said yes to the promotion to ${rung}.` });
    reload();
  };
  /** Ends the agent of the selected Issue after a yes to the question, which names the commits of its work that are not on the default branch. */
  const endSelected = () => {
    const item = selected();
    const agentId = item?.kind === "issue" ? item.issue.agent_id : null;
    if (agentId === null) return setNotice({ text: "The selected line is no Issue with an agent.", color: "muted" });
    prepareEnd(control(), agentId, props.close).then((prepared) => {
      const end = () => prepared.end().then((text) => setNotice({ text }), fail).finally(reload);
      setMode({ kind: "question", under: { kind: "list" }, text: prepared.question, answers: [{ key: "y", label: "yes", does: () => void end() }], other: "no" });
    }, fail);
  };
  const showTexts = () => {
    const agentId = selectedWork()?.agent_id;
    if (agentId === undefined || agentId === null) setNotice({ text: "The selected line has no agent.", color: "muted" });
    else setMode({ kind: "detail", target: { kind: "texts", id: agentId } });
  };
  /** Selects the line `id` for the user over the list that shows from the line `shown`, which keeps its place while the selected line shows. */
  const select = (id: string, shown = top()) => {
    setSeenTop(shown);
    setSelectedId(id);
  };
  const move = (delta: number) => {
    const next = items()[Math.max(0, Math.min(items().length - 1, index() + delta))];
    if (next !== undefined) select(next.id);
  };
  const closeGroup = () => {
    const item = selected();
    if (item === undefined) return;
    const id = item.kind === "issue" ? groupOf(item.issue) : item.kind === "create" ? `repo:${item.write.repo_id}` : item.id;
    setFolded(new Set([...folded(), id]));
    select(id);
  };
  const openGroup = () => {
    const item = selected();
    if (item !== undefined && item.kind !== "issue" && item.kind !== "create") setFolded(new Set([...folded()].filter((id) => id !== item.id)));
  };
  /** Closes or opens the selected owner or Repo, or opens the selected Project or Issue in the detail pane. */
  const enter = () => {
    const item = selected();
    if (item?.kind === "owner" || item?.kind === "repo") (item.open ? closeGroup : openGroup)();
    const opened = openedOf(item);
    if (opened !== undefined) setMode(paneOf(opened));
  };
  // The scrollbox of the detail pane holds the scroll of the pane.
  const [paneBox, setPaneBox] = createSignal<ScrollBoxRenderable>();
  const scroll = (delta: number) => {
    const pane = mode();
    if (pane.kind === "detail" || pane.kind === "field") paneBox()?.scrollBy(delta);
    if (pane.kind === "help") setMode({ ...pane, offset: Math.max(0, Math.min(helpLines().length - height(), pane.offset + delta)) });
  };
  /**
   * Moves the selection and the list by `delta` lines, and one more past a blank line of the list, so the selected line keeps its
   * place, and at an end of the list moves the selection alone. Else the wheel scrolls the text of a popup form, the detail pane, also
   * under an open field, or the help.
   */
  const wheel = (delta: number) => {
    const pane = mode();
    if (pane.kind === "list" || pane.kind === "filter") {
      const row = (step: number) => rows()[Math.max(0, Math.min(rows().length - 1, at() + step))];
      const step = row(delta) === undefined ? delta + Math.sign(delta) : delta;
      const item = row(step);
      if (item !== undefined) select(item.id, Math.max(0, Math.min(rows().length - height(), top() + step)));
    } else if (pane.kind === "form") writes.scroll(pane, delta);
    else scroll(delta);
  };
  /** Selects the line `at` of the shown list, and does what enter does on it. In the filter, the click keeps the filter as enter does. */
  const click = (at: number) => {
    const pane = mode();
    const item = view().shown[at];
    if ((pane.kind !== "list" && pane.kind !== "filter") || item === undefined) return;
    select(item.id);
    setMode({ kind: "list" });
    enter();
  };
  const help = () => {
    const pane = mode();
    if (!("under" in pane)) setMode({ kind: "help", under: pane, offset: 0 });
  };
  const rereadConfig = async () => {
    await readConfig().catch(fail);
    return control().config;
  };
  const menu = boardMenu({ db, configFile: props.configFile, config: rereadConfig, reload, mode, setMode });
  const columns = boardColumns({ configFile: props.configFile, config: rereadConfig, mode, setMode, fail });

  const bindings: Binding[] = [
    { keys: ["j", "down"], label: "j ↓", does: "move down, or scroll the detail pane or the help down", list: () => move(1), detail: () => scroll(1), help: () => scroll(1) },
    { keys: ["k", "up"], label: "k ↑", does: "move up, or scroll the detail pane or the help up", list: () => move(-1), detail: () => scroll(-1), help: () => scroll(-1) },
    { keys: ["h", "left"], label: "h ←", does: "close the group of the selected line", list: closeGroup },
    { keys: ["l", "right"], label: "l →", does: "open the selected group", list: openGroup },
    { keys: ["return"], label: "enter", does: "open or close the selected owner or Repo, open the Project or Issue in the detail pane, or edit a field or open Lifecycle there", list: enter, detail: writes.enter },
    { keys: ["a"], label: "a", does: "open each action of the selected follow-up, and enter starts the proposed one", detail: writes.openActions },
    { keys: ["tab"], label: "tab", does: "in the detail pane, select the next field, Lifecycle, or follow-up, and wrap around", detail: () => writes.moveField(1) },
    { keys: ["shift+tab"], label: "⇧tab", does: "in the detail pane, select the previous field, Lifecycle, or follow-up, and wrap around", detail: () => writes.moveField(-1) },
    { keys: ["escape"], label: "esc", does: "close the detail pane, or clear the filter", list: () => setFilter(""), detail: () => setMode({ kind: "list" }) },
    { keys: ["/"], label: "/", does: "filter by ID, title, status, phase, and Project. enter keeps the filter, esc clears it", list: () => setMode({ kind: "filter" }) },
    { keys: ["d"], label: "d", does: "show or hide the closed Issues", list: () => setClosed(!closed()) },
    { keys: ["c"], label: "c", does: "choose the columns of the board and their order", list: columns.open },
    { keys: ["R"], label: "R", does: "read the database again", list: reload, detail: reload },
    { keys: [","], label: ",", does: "open the config menu, to change config.toml or clear a merge answer", list: menu.open, detail: menu.open },
    { keys: ["?"], label: "?", does: "show all keys", list: help, detail: help },
    { keys: ["q"], label: "q", does: "quit", list: quit, detail: quit, help: quit },
    { keys: ["shift+return"], label: "⇧enter", does: "start an agent for the selected Issue or Project, also in the detail pane, or the review of the PR of the review queue", list: startSelected, detail: startShown },
    { keys: ["t"], label: "t", does: "go to the Rex tab of the agent, and resume a lost agent first", list: () => goToTab(selectedAgent()), detail: () => goToTab(paneAgent()) },
    { keys: ["s"], label: "s", does: "skip the PR of the review queue and load the next PR, or end a review by hand and close its tab", list: reviews.skip },
    { keys: ["y"], label: "y", does: "say yes to the promotion to prod when its Repo asks for the yes", list: promote },
    { keys: ["E"], label: "E", does: "end the agent of the selected Issue and close its tab, after a yes", list: endSelected },
    { keys: ["w"], label: "w", does: "show the last texts that the agent of the selected line wrote", list: showTexts },
    { keys: ["e"], label: "e", does: "open the selected Issue in the detail pane with its first field selected, edit the selected field there, or edit the summary or the body of the selected Project", list: writes.edit, detail: writes.edit },
    { keys: ["n"], label: "n", does: "create an Issue in the selected Repo or Project", list: writes.create },
    { keys: ["x"], label: "x", does: "delete the selected Issue or Project in its Tracker, after a prompt", list: writes.remove, detail: writes.remove },
    { keys: ["r"], label: "r", does: "resend your text of a draft in the detail pane", detail: writes.resend },
    { keys: ["v"], label: "v", does: "revert a draft of the detail pane to the text of its Tracker", detail: writes.revert },
    { keys: ["u"], label: "u", does: "upgrade Lander to the release that the header names", list: upgrade.press, detail: upgrade.press },
    { keys: [], label: "wheel", does: "move the selection with the scroll of the list, or scroll the detail pane, the help, or the text of a popup" },
    { keys: [], label: "click", does: "select a line and do what enter does, or press a button or Lifecycle" },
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

  useKeyboard((key) => {
    setNotice(undefined);
    const pane = mode();
    if (pane.kind === "editor") return writes.pressEditor(pane, key);
    // No renderable outside the editor reads keys, so the key that opens the editor does not reach it.
    key.preventDefault();
    if (key.ctrl && key.name === "c") return quit();
    if (pane.kind === "filter") typeFilter(key);
    else if (pane.kind === "config") menu.press(pane, nameOf(key), (text) => edited(text, key));
    else if (pane.kind === "columns") columns.press(pane, nameOf(key));
    else if (pane.kind === "form" || pane.kind === "field") writes.press(pane, nameOf(key), (text) => edited(text, key));
    else if (pane.kind === "question") {
      setMode(pane.under);
      answerOf(pane.answers, key)?.does();
    }
    else {
      const action = bindings.find((binding) => binding.keys.includes(nameOf(key)))?.[pane.kind];
      if (action !== undefined) action();
      else if (pane.kind === "help") setMode(pane.under);
    }
  });

  const body = (): Line[] => {
    const width = size().width;
    const current = place();
    if (current.kind === "help") return helpLines().slice(current.offset, current.offset + height());
    if (current.kind === "detail") return [];
    if (filter() !== "" && items().length === 0) return [textLine("  No Issue matches the filter.", width, "muted")];
    if (items().length === 0) {
      const hint = configured() ? [] : [line([{ text: "   " }, { text: "New here? ", color: "muted" }, { text: "Ask your agent to set up Lander.", color: "accent" }], width)];
      return [textLine("  No Repos yet.", width, "muted"), ...hint];
    }
    const chosen = selected();
    return view().shown.map((item) => (item === undefined ? line([], width) : itemLine(item, states(), data().drafts, columnWidths(), data().now, width, item === chosen)));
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
    ...bottomLines(bottomOf({ mode: mode(), notice: notice(), filter: filter(), closed: closed(), selected: selected(), item: writes.item(), unfolded: writes.unfolded() }), size().width),
  ]);
  /** The preview of the selected line right above the rule, while the list shows and keeps at least as many lines as the preview. */
  const preview = createMemo((): Line[] => {
    const shown = place().kind;
    const item = selected();
    if ((shown !== "list" && shown !== "filter") || item === undefined) return [];
    const lines = previewLines(item, data().work, states(), size().width);
    // A blank line keeps the preview apart from the selected line when the list fills its room.
    return size().height - header().length - bottom().length >= 2 * lines.length + 1 ? [line([], size().width), ...lines] : [];
  });

  /** The lines of the popup and its border, between the header and the rule. */
  const popupHeight = () => size().height - header().length - bottom().length;
  // The list scrolls over its lines with their blank lines. The draw and the click both read the lines of `view`.
  const rows = createMemo(() => spaced(items()));
  const at = () => rows().indexOf(items()[index()]);
  const height = () => Math.max(1, size().height - header().length - preview().length - bottom().length);
  const columnWidths = createMemo(() => columnsOf(items(), states(), data().drafts, control().config.board.columns, data().now, size().width));
  const view = createMemo(() => shownRows(rows(), columnWidths().headed, at(), seenTop(), height()));
  const top = () => view().top;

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
        <Show when={shownDetail()}>
          <DetailPane sections={detail()} field={field()} visible={place().kind === "detail"} onPress={writes.pressButton} ref={setPaneBox} />
        </Show>
        <box flexDirection="column" flexGrow={1} visible={place().kind !== "detail"}>
          <Show when={writes.shown()} keyed fallback={<Index each={body()}>{(line, at) => <Row line={line()} onPress={() => click(at)} />}</Index>}>
            {(pane: Extract<Mode, { kind: "editor" }>) => <Editor {...writes.editor(pane)} />}
          </Show>
        </box>
        <Index each={[...preview(), ...bottom()]}>{(line) => <Row line={line()} />}</Index>
        <Show when={popupOf(mode())}>{(shown: Accessor<PopupContent>) => <Popup content={shown()} top={header().length} height={popupHeight()} onPress={writes.pressButton} />}</Show>
      </box>
    </Colors.Provider>
  );
}

/**
 * The config of the renderer of the board. The board quits on ctrl+c itself, so that ctrl+c in the editor does not quit. OpenTUI finds
 * no support for notifications in Rex, and Rex shows OSC 777 as a notification of macOS with the Rex icon, so the board picks OSC 777.
 */
export const boardRenderer = { exitOnCtrlC: false, environment: { OPENTUI_NOTIFICATION_PROTOCOL: "osc777" } } as const;

/**
 * The board, and in its place the frame of `NewerFrame` after another build migrated the database to a version that this build does not
 * know. The end of the board ends each of its timers and watches, its keys, and its reads, so no SQL of this build runs on the new schema.
 */
export function Board(props: BoardProps) {
  const [newer, setNewer] = createSignal(false);
  return (
    <Show when={newer()} fallback={<CurrentBoard {...props} onNewer={() => setNewer(true)} />}>
      <NewerFrame theme={props.control.config.theme} />
    </Show>
  );
}

/** Draws the board from the rows of the database, and draws it again after each change of the rows. */
export function openBoard(props: BoardProps): Promise<void> {
  removeLibraryCopies();
  return render(() => <Board {...props} />, boardRenderer);
}
