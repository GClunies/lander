import { render, useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid";
import { type Accessor, createEffect, createMemo, createSignal, from, Index, onCleanup, Show } from "solid-js";
import { ConfigError } from "../core/config/field.ts";
import { loadConfig } from "../core/config/load.ts";
import { changeSetting, readSettings, type Setting } from "../core/config/settings.ts";
import { watchDatabase } from "../core/database.ts";
import { sayYes } from "../core/merge.ts";
import type { MissionRow } from "../core/mission.ts";
import { sayPromoteYes } from "../core/promote.ts";
import { readReviewQueue, skipPullRequest } from "../core/review-queue.ts";
import { readIssueDetail, readMissionTexts, readWork } from "../core/work.ts";
import type { RexBlockId } from "../harness/contract.ts";
import type { Launched } from "../telemetry/launch.ts";
import type { TelemetryState, TelemetryWatch } from "../telemetry/process/background.ts";
import { type Contact, type Control, goToMission, missionOf, permits, type PreparedStart, prepareMission, type Target, watchMissions } from "../telemetry/mission.ts";
import { giveYes, startReview } from "../telemetry/review/mission.ts";
import { type PlanTarget, startPlan } from "../telemetry/plan.ts";
import type { SetupSources } from "../telemetry/setup.ts";
import { chatCommands, chatLines, chatRows, chatSender, type Exchange, resized } from "./chat.ts";
import { type Color, columnsOf, headerLines, issueLines, itemLine, type Line, projectLines, textLine, textsLines } from "./lines.ts";
import { type Menu, menuFooter, pressMenu } from "./menu.ts";
import { MenuPopup, Row } from "./rows.tsx";
import { edited, type Key, nameOf } from "./keys.ts";
import { type Setup, setupFooter, setupLines } from "./setup/flow.ts";
import { setupRunner } from "./setup/run.ts";
import { removeLibraryCopies } from "./library.ts";
import { groupOf, type Item, itemsOf, missionIdOf, reviewItems } from "./tree.ts";

/** The detail pane shows an Issue, a Project, or the last texts of a mission. */
type Pane = { kind: "list" } | { kind: "filter" } | { kind: "detail"; target: { kind: "issue" | "project" | "texts"; id: number }; offset: number };
/** What the board shows and how it reads keys. The help, the config menu, the chat, and a question go back to the pane under them. `y` answers yes to the question. */
type Mode =
  | Pane
  | { kind: "help"; under: Pane; offset: number }
  | { kind: "config"; under: Pane; menu: Menu }
  | { kind: "chat"; under: Pane }
  | { kind: "question"; under: Pane; text: string; yes: () => void };
/** One key of the board, with its action in the list, in the detail pane, and in the help. `?` lists each binding. */
type Binding = { keys: string[]; label: string; does: string; list?: () => void; detail?: () => void; help?: () => void };
/** A line of text for the footer, until the next key, for example the result of a mission start. */
type Notice = { text: string; color?: Color };
/** What the board needs: the config file, the control of the missions, the ways to focus and to close a Rex tab, the sources of the setup, and the watch of telemetry, which the first frame does not wait for. */
type BoardProps = { configFile: string; control: Control; focus: (block: RexBlockId) => Promise<void>; close: (block: RexBlockId) => Promise<void>; sources: SetupSources; telemetry: TelemetryWatch };

export function Board(props: BoardProps) {
  const renderer = useRenderer();
  const size = useTerminalDimensions();
  const { db } = props.control;
  // The setup writes a new config.toml, and the board then uses the new config with no restart.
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
  const header = () => headerLines(data().work, telemetry(), props.control.home, size().width);

  const [notice, setNotice] = createSignal<Notice>();
  const fail = (error: Error) => setNotice({ text: error.message, color: "bad" });
  // The contact of each mission that runs, from the status of its harness. A resume gives a mission a new tab, so its watch starts again.
  const [contacts, setContacts] = createSignal<ReadonlyMap<number, Contact>>(new Map());
  const watches = watchMissions(props.control.adapterFor, () => setContacts(watches.contacts()), fail);
  createEffect(() => {
    watches.update(data().work.missions);
    setContacts(watches.contacts());
  });
  onCleanup(() => watches.stop());
  // The lines whose start runs, by the ID of the line.
  const [starting, setStarting] = createSignal<ReadonlySet<string>>(new Set());
  const startEnded = (id: string) => setStarting(new Set([...starting()].filter((other) => other !== id)));

  const [mode, setMode] = createSignal<Mode>({ kind: "list" });
  const [closed, setClosed] = createSignal<ReadonlySet<string>>(new Set());
  const [filter, setFilter] = createSignal("");
  const [landed, setLanded] = createSignal(false);
  const [selectedId, setSelectedId] = createSignal("");
  const [chatShown, setChatShown] = createSignal(true);
  const [chatPercent, setChatPercent] = createSignal(props.control.config.chat.height_percent);
  const [draft, setDraft] = createSignal("");
  const [exchange, setExchange] = createSignal<Exchange>();
  const [setup, setSetup] = createSignal<Setup>();
  // With no config.toml, the chat box names the setup.
  const [configured, setConfigured] = createSignal(true);
  Bun.file(props.configFile).exists().then(setConfigured);
  const runner = setupRunner(
    {
      file: props.configFile,
      sources: props.sources,
      repos: () => control().config.repos,
      written: async () => {
        const config = await loadConfig(props.configFile);
        setControl({ ...control(), config });
        setChatPercent(config.chat.height_percent);
        setConfigured(true);
        reload();
      },
    },
    { get: setup, set: setSetup },
    (error) => setExchange({ question: chatCommands[0].name, answer: { kind: "failed", error } }),
  );
  // The help lists each key in the room of the list and of the chat box. The setup takes at least 14 lines, so that a list has room.
  const chatHeight = () => {
    if (!chatShown() || mode().kind === "help") return 0;
    const rows = chatRows(chatPercent(), size().height);
    return setup() === undefined ? rows : Math.max(rows, Math.min(size().height - 3, 14));
  };

  const items = createMemo(() => {
    const view = { closed: closed(), filter: filter(), landed: landed() };
    return [...reviewItems(data().review, view), ...itemsOf(data().work, view)];
  });
  // A selected line that leaves the list gives the selection to the line at its place.
  const index = createMemo<number>((last) => {
    const found = items().findIndex((item) => item.id === selectedId());
    return found >= 0 ? found : Math.max(0, Math.min(last, items().length - 1));
  }, 0);
  const height = () => Math.max(1, size().height - 1 - header().length - chatHeight());
  const top = createMemo<number>((last) => {
    const shown = Math.min(Math.max(last, index() - height() + 1), index());
    return Math.max(0, Math.min(shown, items().length - height()));
  }, 0);
  const detail = createMemo((): Line[] => {
    const pane = mode();
    const shown = "under" in pane ? pane.under : pane;
    if (shown.kind !== "detail") return [];
    const { work, now } = data();
    if (shown.target.kind === "project") return projectLines(shown.target.id, work, size().width);
    if (shown.target.kind === "texts") return textsLines(shown.target.id, readMissionTexts(db, shown.target.id), now, size().width);
    const issue = work.issues.find((i) => i.id === shown.target.id);
    return issue === undefined ? [] : issueLines(issue, work, readIssueDetail(db, issue.id), now, size().width);
  });

  const selected = () => items()[index()];
  const quit = () => renderer.destroy();
  /** The mission of the selected line, if it runs. */
  const selectedMission = () => {
    const item = selected();
    const missionId = item === undefined ? null : missionIdOf(item);
    return data().work.missions.find((row) => row.id === missionId);
  };
  /** Reads the rows of a start when its tab opens, and again when its harness gives the session, or shows the reason when it gives none. */
  const watchStart = ({ session }: Launched) => {
    reload();
    session.then(reload, (error: Error) => {
      fail(error);
      reload();
    });
  };
  /** Shows a start in the footer when its tab opens, and watches its session. */
  const started = (text: (id: number) => string) => (launched: Launched) => {
    setNotice({ text: text(launched.id) });
    watchStart(launched);
  };
  /** Starts the review of the PR of the review queue in a new session in a new tab, and closes the tab of the review before it. */
  const review = (item: Extract<Item, { kind: "review" }>) => {
    if (item.mission !== undefined || starting().has(item.id)) return;
    const name = `${item.pr.github_repo}#${item.pr.number}`;
    setStarting(new Set([...starting(), item.id]));
    setNotice({ text: `Starting the review of ${name}…`, color: "dim" });
    startReview(control(), item.pr, { kind: "queue", close: props.close })
      .then((start) => (start.kind === "started" ? started((id) => `Mission ${id} reviews ${name}.`)(start.launched) : goTo(start.row)), fail)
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
    if (item.kind === "hand") props.close(missionOf(item.mission).block).catch(fail);
    setNotice({ text: item.kind === "hand" ? `Ended the review of ${name}.` : `Skipped ${name}. It goes to the end of the review queue.`, color: "dim" });
    reload();
  };
  /** Gives the yes of the user to the draft review, while the review mission works or is idle, so the mission posts it. */
  const approveDraft = () => {
    const item = selected();
    if ((item?.kind !== "review" && item?.kind !== "hand") || item.mission === undefined) return;
    const name = `${item.pr.github_repo}#${item.pr.number}`;
    if (!permits(contacts().get(item.mission.id))) {
      setNotice({ text: "Lander gives the yes only while the review mission works or is idle. Press t to go to its tab.", color: "bad" });
      return;
    }
    giveYes(control(), item.pr, item.mission).then(
      (given) => setNotice({ text: given ? `The review mission posts the review of ${name}.` : `post_review is "auto", so the review mission posts the review of ${name} by itself.` }),
      fail,
    );
  };
  /** Runs the start of the line `id`, and shows the result in the footer. `name` names the target. */
  const launch = (id: string, name: string, prepared: PreparedStart) => {
    setStarting(new Set([...starting(), id]));
    setNotice({ text: `Starting a mission for ${name}…`, color: "dim" });
    prepared
      .start()
      .then(started((id) => `Mission ${id} runs for ${name}.`), fail)
      .finally(() => startEnded(id));
  };
  /** What a plan mission of the line plans, with its name for the footer: the Issue, or the Project in the Repo of its group. */
  const planOf = (item: Item | undefined): { target: PlanTarget; name: string } | undefined => {
    if (item?.kind === "issue") return { target: { reference: item.issue.url }, name: item.issue.key };
    if (item?.kind !== "project") return undefined;
    const project = data().work.projects.find((p) => p.id === item.projectId);
    return project === undefined ? undefined : { target: { reference: project.url, repo: item.repo }, name: project.title };
  };
  /** Starts a plan mission for the selected Issue or Project. A start that fails gives its reason in the footer. */
  const plan = () => {
    const item = selected();
    const planned = planOf(item);
    if (item === undefined || planned === undefined || starting().has(item.id)) return;
    setStarting(new Set([...starting(), item.id]));
    setNotice({ text: `Starting a plan mission for ${planned.name}…`, color: "dim" });
    startPlan(control(), planned.target)
      .then(started((id) => `Plan mission ${id} runs for ${planned.name}.`), fail)
      .finally(() => startEnded(item.id));
  };
  /** What `shift+enter` starts on the line, with its name for the footer: an Issue with no mission, or the Project in the Repo of its group. */
  const startOf = (item: Item): { name: string; target: Target } | undefined => {
    if (item.kind === "issue") return item.issue.mission_id === null ? { name: item.issue.key, target: { kind: "issue", reference: item.issue.url } } : undefined;
    if (item.kind !== "project") return undefined;
    const project = data().work.projects.find(({ id }) => id === item.projectId);
    return project === undefined ? undefined : { name: item.title, target: { kind: "project", reference: project.url, repo: item.repo } };
  };
  /** Starts a mission for the selected Issue with no mission, or for the selected Project after a yes when its gate `start_project` asks. */
  const start = () => {
    const item = selected();
    if (item?.kind === "review") return review(item);
    const chosen = item === undefined ? undefined : startOf(item);
    if (item === undefined || chosen === undefined || starting().has(item.id)) return;
    prepareMission(control(), chosen.target, "manual").then((prepared) => {
      if (prepared.question === undefined) launch(item.id, chosen.name, prepared);
      else setMode({ kind: "question", under: { kind: "list" }, text: prepared.question, yes: () => launch(item.id, chosen.name, prepared) });
    }, fail);
  };
  /** Moves the focus to the tab of the mission. The last contact of its watch tells if the mission is lost, so the key waits for no status. */
  const goTo = (row: MissionRow) => {
    const lost = contacts().get(row.id)?.kind === "lost";
    if (lost) setNotice({ text: `Resuming mission ${row.id}…`, color: "dim" });
    goToMission(control(), row, lost, props.focus)
      .then(() => {
        if (lost) setNotice(undefined);
      }, fail)
      .finally(() => {
        // The resume writes the row with the connection of the board, and the watch of the database sees only the commits of other connections.
        if (lost) reload();
      });
  };
  const goToTab = () => {
    const row = selectedMission();
    if (row !== undefined) goTo(row);
  };
  /** The Issue or the request of the selected line, with its stage and its mission. */
  const selectedPayload = () => {
    const item = selected();
    if (item?.kind === "issue") return item.issue;
    return item?.kind === "request" ? item.request : undefined;
  };
  /** Writes the yes of the user to the merge of the mergeable PR of the selected line, when its Repo asks for the yes. Telemetry then tells the mission. */
  const yes = () => {
    const payload = selectedPayload();
    const number = payload === undefined ? undefined : sayYes(db, control().config, payload.stage, Date.now());
    setNotice(number === undefined ? { text: "The selected line waits for no yes to merge.", color: "dim" } : { text: `You said yes to the merge of PR ${number}.` });
    reload();
  };
  /** Writes the yes of the user to the promotion to prod of the selected line, when its Repo asks for the yes on the board. Telemetry then tells the mission. */
  const promote = () => {
    const payload = selectedPayload();
    const rung = payload === undefined ? undefined : sayPromoteYes(db, control().config, payload.stage, Date.now());
    setNotice(rung === undefined ? { text: "The selected line waits for no yes to promote.", color: "dim" } : { text: `You said yes to the promotion to ${rung}.` });
    reload();
  };
  const showTexts = () => {
    const missionId = selectedPayload()?.mission_id;
    if (missionId === undefined || missionId === null) setNotice({ text: "The selected line has no mission.", color: "dim" });
    else setMode({ kind: "detail", target: { kind: "texts", id: missionId }, offset: 0 });
  };
  const move = (delta: number) => {
    const next = items()[Math.max(0, Math.min(items().length - 1, index() + delta))];
    if (next !== undefined) setSelectedId(next.id);
  };
  const closeGroup = () => {
    const item = selected();
    if (item === undefined) return;
    const id = item.kind === "issue" ? groupOf(item.issue) : item.id;
    setClosed(new Set([...closed(), id]));
    setSelectedId(id);
  };
  const openGroup = () => {
    const item = selected();
    if (item !== undefined && item.kind !== "issue") setClosed(new Set([...closed()].filter((id) => id !== item.id)));
  };
  const openDetail = () => {
    const item = selected();
    if (item?.kind === "issue") setMode({ kind: "detail", target: { kind: "issue", id: item.issue.id }, offset: 0 });
    if (item?.kind === "project" && item.projectId !== null) setMode({ kind: "detail", target: { kind: "project", id: item.projectId }, offset: 0 });
  };
  const scroll = (delta: number) => {
    const pane = mode();
    if (pane.kind !== "detail" && pane.kind !== "help") return;
    const length = pane.kind === "detail" ? detail().length : helpLines().length;
    setMode({ ...pane, offset: Math.max(0, Math.min(length - height(), pane.offset + delta)) });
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

  const focusChat = () => {
    const pane = mode();
    if ("under" in pane) return;
    setChatShown(true);
    setMode({ kind: "chat", under: pane });
  };
  const showChat = () => setChatShown(!chatShown());
  const taller = () => setChatPercent((percent) => resized(percent, 1));
  const shorter = () => setChatPercent((percent) => resized(percent, -1));
  const board = () => ({ control: control(), work: data().work, contacts: contacts(), selected: selected(), tabs: { started: watchStart, goTo } });
  const sender = chatSender(board, { get: exchange, set: setExchange }, { setup: () => runner.open(), reload });
  // A new question and the quit of the board stop the command of the question that loads.
  onCleanup(sender.stop);

  const bindings: Binding[] = [
    { keys: ["j", "down"], label: "j ↓", does: "move down, or scroll the detail pane or the help down", list: () => move(1), detail: () => scroll(1), help: () => scroll(1) },
    { keys: ["k", "up"], label: "k ↑", does: "move up, or scroll the detail pane or the help up", list: () => move(-1), detail: () => scroll(-1), help: () => scroll(-1) },
    { keys: ["h", "left"], label: "h ←", does: "close the group of the selected line", list: closeGroup },
    { keys: ["l", "right"], label: "l →", does: "open the selected group", list: openGroup },
    { keys: ["return"], label: "enter", does: "open the selected Project or Issue in the detail pane", list: openDetail },
    { keys: ["escape"], label: "esc", does: "close the detail pane, or clear the filter", list: () => setFilter(""), detail: () => setMode({ kind: "list" }) },
    { keys: ["/"], label: "/", does: "filter the Issues by ID and title. enter keeps the filter, esc clears it", list: () => setMode({ kind: "filter" }) },
    { keys: ["d"], label: "d", does: "show or hide the landed Issues", list: () => setLanded(!landed()) },
    { keys: ["R"], label: "R", does: "read the database again", list: reload, detail: reload },
    { keys: [","], label: ",", does: "open the config menu, to change the settings of config.toml", list: openMenu, detail: openMenu },
    { keys: ["?"], label: "?", does: "show all keys", list: help, detail: help },
    { keys: ["q"], label: "q", does: "quit", list: quit, detail: quit, help: quit },
    { keys: ["shift+return"], label: "⇧enter", does: "start a mission for the selected Issue or Project, or the review of the PR of the review queue", list: start },
    { keys: ["p"], label: "p", does: "start a plan mission for the selected Issue or Project", list: plan },
    { keys: ["t"], label: "t", does: "go to the Rex tab of the mission, and resume a lost mission first", list: goToTab },
    { keys: ["s"], label: "s", does: "skip the PR of the review queue and load the next PR, or end a review by hand and close its tab", list: skip },
    { keys: ["y"], label: "y", does: "say yes to the draft review, or to the promotion to prod when its Repo asks for the yes", list: () => (selected()?.kind === "review" || selected()?.kind === "hand" ? approveDraft() : promote()) },
    { keys: ["tab"], label: "tab", does: "move the focus to the chat box, and back to the board", list: focusChat, detail: focusChat },
    { keys: ["c"], label: "c", does: "hide or show the chat box", list: showChat, detail: showChat },
    { keys: ["+"], label: "+", does: "make the chat box taller", list: taller, detail: taller },
    { keys: ["-"], label: "-", does: "make the chat box shorter", list: shorter, detail: shorter },
    { keys: ["m"], label: "m", does: "say yes to the merge of a mergeable PR, when its Repo asks for the yes", list: yes },
    { keys: ["w"], label: "w", does: "show the last texts that the mission of the selected line wrote", list: showTexts },
  ];
  const helpLines = (): Line[] => [textLine("Keys", size().width, "dim"), ...bindings.map((b) => textLine(`  ${b.label.padEnd(7)}${b.does}`, size().width))];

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

  /** In the chat box, the setup takes the keys while it runs, and `enter` sends the draft. */
  const typeChat = (pane: Extract<Mode, { kind: "chat" }>, key: Key) => {
    if (setup() !== undefined) {
      if (!runner.press(nameOf(key), (text) => edited(text, key))) setMode(pane.under);
    } else if (key.name === "tab") setMode(pane.under);
    else if (key.name === "return") {
      sender.send(draft().trim());
      setDraft("");
    } else setDraft(edited(draft(), key));
  };

  useKeyboard((key) => {
    setNotice(undefined);
    const pane = mode();
    if (pane.kind === "filter") typeFilter(key);
    else if (pane.kind === "config") typeMenu(pane, key);
    else if (pane.kind === "chat") typeChat(pane, key);
    else if (pane.kind === "question") {
      setMode(pane.under);
      if (nameOf(key) === "y") pane.yes();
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
    if (items().length === 0) return [textLine(filter() === "" ? "  No Repos yet." : "  No Issue matches the filter.", width, "dim")];
    const columns = columnsOf(items(), contacts(), width);
    return items()
      .slice(top(), top() + height())
      .map((item, at) => itemLine(item, contacts(), columns, data().now, width, top() + at === index()));
  };

  /** The lines of the chat box: the setup while it runs, and else the chat. */
  const chatBox = (): Line[] => {
    const running = setup();
    if (running !== undefined) return setupLines(running, props.configFile, size().width, chatHeight());
    return chatLines(exchange(), draft(), mode().kind === "chat", configured(), size().width, chatHeight());
  };

  const menu = () => {
    const pane = mode();
    return pane.kind === "config" ? pane.menu : undefined;
  };

  const footer = (): string => {
    const pane = mode();
    const shown = notice();
    const running = setup();
    if (shown !== undefined && pane.kind !== "filter" && pane.kind !== "config" && pane.kind !== "question") return shown.text;
    switch (pane.kind) {
      case "filter":
        return `/${filter()}▏  enter keep · esc clear`;
      case "help":
        return "j k scroll · other key close · q quit";
      case "config":
        return menuFooter(pane.menu);
      case "chat":
        return running === undefined ? "enter ask · tab back to the board" : setupFooter(running);
      case "question":
        return `${pane.text}  y yes · other key no`;
      case "detail":
        return "j k scroll · esc close · ? all keys · q quit";
      case "list":
        if (filter() !== "") return `/${filter()}  esc clear · ? all keys · q quit`;
        if (selected()?.kind === "review") return "⇧enter review · t tab · y post · s skip · ? all keys · q quit";
        if (selected()?.kind === "hand") return "t tab · y post · s end · ? all keys · q quit";
        return `enter open · / filter · d ${landed() ? "hide" : "show"} landed · ? all keys · q quit`;
    }
  };

  return (
    <box flexDirection="column" width="100%" height="100%">
      <Index each={header()}>{(line) => <Row line={line()} />}</Index>
      <box flexDirection="column" flexGrow={1}>
        <Index each={body()}>{(line) => <Row line={line()} />}</Index>
      </box>
      <Show when={chatHeight() > 0}>
        <box flexDirection="column" height={chatHeight()}>
          <Index each={chatBox()}>{(line) => <Row line={line()} />}</Index>
        </box>
      </Show>
      <Row line={textLine(footer(), size().width, notice() === undefined ? "dim" : notice()?.color)} />
      <Show when={menu()}>{(shown: Accessor<Menu>) => <MenuPopup menu={shown()} />}</Show>
    </box>
  );
}

/** Draws the board from the rows of the database, and draws it again after each change of the rows. */
export function openBoard(props: BoardProps): Promise<void> {
  removeLibraryCopies();
  return render(() => <Board {...props} />);
}