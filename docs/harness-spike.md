# Harness spike record

This record shows how Flywheel, Claude, and OpenAI do each operation of the harness contract. "OpenAI" is the Codex CLI. Every output in this record comes from a run on the Mac of the user on 2026-12-10. The record ends with a proposed contract, after the evidence. The contract freezes when the user approves the PR of this record.

## How to read this record

- `$PROJ` is a scratch Git repo with one commit. On this Mac it is `/private/tmp/claude-504/…/scratchpad/proj`.
- `$SCRATCH` is the parent folder of `$PROJ`. `~` is the home folder.
- `$S` is a Rex session that the spike made with `rex new lander-spike -c "$PROJ" --window base --json`. Later runs used the sessions `lander-spike-2` and `lander-spike-3`, made the same way. The spike closed each tab that it opened, and then it closed each session with `rex kill`.
- Outputs show `$PROJ`, `$SCRATCH`, and `~` in place of the full paths. Nothing else in an output is changed. "…" marks text that the record cuts.
- Each prompt is short, for example "Reply with the word ok and nothing else.", to keep model spend low.
- The scripts are in `spikes/`. The record writes their commands from the root of this repo. The runs used the absolute path of the scripts.
- The runs used `spikes/acp-client.ts` under an earlier name, and the record gives its current name.
- Outputs from Rex and Flywheel wrap each event in a key of the event format. The record cuts that key, and "…" marks the cut.

| Script | What it does |
|---|---|
| `spikes/acp-client.ts` | An ACP v1 client. It starts an agent, sends `initialize`, a session method, and prompts, and writes each JSON-RPC message to a JSONL file. It approves each permission request and accepts each form elicitation. |
| `spikes/rex-tab.ts` | Opens one tab in `$S`, runs a program in it, records `rex events -s "$S" --json`, types text with `com.superlogical.terminal.write`, and closes the tab. |
| `spikes/shared-chat.ts` | Opens the TUI of one harness in a tab, then opens the same chat with an ACP client at the same time. |
| `spikes/flywheel-start.ts` | Opens the Flywheel TUI in a tab, finds its chat, and sends the first prompt over ACP. |
| `spikes/codex-queue.ts` | Opens the Codex TUI in a tab and sends a message to it with `codex queue`. |

The record names the three ACP agents as follows:

```sh
FW='flywheel --headless'
CL='env CLAUDE_CODE_EXECUTABLE=~/.local/bin/claude npx -y @agentclientprotocol/claude-agent-acp@0.116.0'
CX='env CODEX_PATH=/opt/homebrew/bin/codex npx -y @agentclientprotocol/codex-acp@2.13.0'
```

## Versions

| Program | Command | Output |
|---|---|---|
| Flywheel | `flywheel --version` | `flywheel 0.1.5 (build 347c909707745d9dc67616c716d8f21e7235a9962e865a25fddf69baf66499ea)` |
| Claude Code | `claude --version` | `2.1.332 (Claude Code)` |
| Codex CLI | `codex --version` | `codex-cli 0.175.0` |
| Rex | `rex whoami --json` | `"rex_version": "0.1.0-preview.25"`, `"api_revision": 24` |
| Bun | `bun --version` | `1.3.12` |
| Claude ACP adapter | `initialize` result | `"agentInfo":{"name":"@agentclientprotocol/claude-agent-acp","title":"Claude Agent","version":"0.116.0"}` |
| Codex ACP adapter | `initialize` result | `"agentInfo":{"name":"@agentclientprotocol/codex-acp","title":"Codex","version":"2.13.0"}` |

The Zed packages moved to the `@agentclientprotocol` scope. `npm view @zed-industries/claude-agent-acp deprecated` gave `This package has been renamed to @agentclientprotocol/claude-agent-acp. Please migrate to continue receiving updates.` `npm view @zed-industries/codex-acp deprecated` gave `This package has been replaced by @agentclientprotocol/codex-acp. Please migrate to continue receiving updates.`

## The operations

Each cell gives the command or protocol message and the output of the run. The E numbers point to the evidence sections.

| Operation | Flywheel | Claude | OpenAI (Codex CLI) |
|---|---|---|---|
| start | Open `flywheel` in a tab. Then `flywheel events search --type chat.tree.created --since 2026-12-10T14:29:57.501Z --json --limit 5` gave `"type":"chat.tree.created",…"sessionId":"f51214a94e1d"`. Then ACP `session/load` and `session/prompt` "Reply with the word started and nothing else." gave `"stopReason":"end_turn"`, and the tab showed `• started`. (E7) | `claude --session-id 4d41e0bd-00a7-4c4c-a5dd-e1dce909234d --model sonnet '<prompt>'` in a tab gave `⏺ unknown`. The OSC 7577 record was `claude --resume 4d41e0bd-00a7-4c4c-a5dd-e1dce909234d --model sonnet`. (E6) | `codex -C "$PROJ" 'Reply with the word ok and nothing else.'` in a tab gave `• ok`. ACP `session/list` on `CX` then gave `{"sessionId":"01a2605f-23eb-7460-b238-a21e0bb356c4","cwd":"$PROJ","title":"Reply with ok",…}` for the thread of that tab. (E5, E9) |
| resume | ACP `{"method":"session/resume","params":{"sessionId":"ce0b03ab4e0a","cwd":"$PROJ","mcpServers":[]}}` gave `{"result":{"configOptions":[…]}}`. The prompt "What word did you reply with in your first answer of this chat?…" gave `ok`. The TUI has no flag for it: `flywheel --resume 3bd201c340c3` gave `Unknown option: --resume`. (E4, E8) | `claude --resume 0607f4f2-0cfd-4e7e-a32f-4e54550d4962 --model sonnet` in a new tab, then "What word did you reply with in your first answer of this chat?…" gave `⏺ ok`. (E8) | `codex resume 01a2604c-1628-76e1-b0e6-4c6abbfc3dcd` in a new tab, then the same question gave `• ok`. (E8) |
| deliver | ACP `session/prompt` "Reply with the word shared and nothing else." into the chat of the TUI gave `shared`, and the TUI showed `• shared`. (E10) | `rex api call -s "$S" com.superlogical.terminal.write '{"block_id":"…","args":{"data":"Reply with the word two and nothing else."}}'`, then `{"data":"\r"}`, gave `⏺ two`. (E5, E11) | `codex queue --thread 01a2606a-f8d6-7870-8c91-6a8926c2d1cd --message 'Reply with the word queued and nothing else.'` gave `Queued message 01a2606b-2e08-70e0-92a8-3475f8d4e9b3 for thread 01a2606a-f8d6-7870-8c91-6a8926c2d1cd.`, and the tab showed `• queued`. (E11) |
| status | No OSC 7501. `flywheel events search --session 3bd201c340c3 --type chat.turn --json` gave `"type":"chat.turn.started"` and `"type":"chat.turn.stopped",…"ending":{"kind":"completed"}`. A question gave `"type":"agent_input.requested"`. (E12) | `rex events -s "$S" --json` gave `"name":"program_status_changed",…"state":"working","app":"claude-code"`, then `"state":"done"`. The trust dialog gave `"state":"blocked","kind":"permission",…"msg":"trust this folder"`. (E5) | `rex events -s "$S" --json` gave `"state":"working","app":"codex"`, then `"state":"done"`. The trust dialog gave `"id":"startup/trust",…"state":"blocked","kind":"permission"`. (E5) |
| ask | `flywheel --headless --task 'Reply with the word ok and nothing else.' --disable-tool write --disable-tool edit --disable-tool bash --disable-tool code --jsonl` gave `"kind":"chat.terminal","completed":true,…"finalMessage":"ok"`. (E13) | `claude -p --model haiku --tools Read,Grep,Glob --no-session-persistence --output-format json 'Reply with the word ok and nothing else.'` gave `"result":"ok"`. (E13) | `codex exec -s read-only --ephemeral --json 'Reply with the word ok and nothing else.'` gave `{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"ok"}}`. (E13) |
| subagents | Yes. The prompt "Delegate to one subagent. The subagent runs the shell command pwd in its own git worktree…" gave `"title":"Subagent","kind":"other"`. The agent made the worktree with `git worktree add --detach ../proj-pwd-wt HEAD` and replied `$SCRATCH/proj-pwd-wt`. (E14) | Yes. The prompt "Use the Agent tool with isolation set to worktree…" gave `"sessionUpdate":"subagent_update","sessionId":"a994d610b2942532d","cwd":"~/.worktrunk/worktrees/proj.agent-a994d610b2942532d"`. (E14) | Yes, without a worktree. The prompt "Spawn one subagent…" gave `"sessionUpdate":"subagent_update",…"cwd":"$PROJ"`. When the prompt told the subagent to run `git worktree add --detach ../proj-cx-wt`, it replied `$SCRATCH/proj-cx-wt`. (E14) |

## Rex OSC 7501 and OSC 7577

| Harness | Sends OSC 7501 by itself | Sends OSC 7577 by itself |
|---|---|---|
| Flywheel 0.1.5 | No | No |
| Claude Code 2.1.332 | Yes | No. The SessionStart hook of Rex sends it. |
| Codex CLI 0.175.0 | Yes | No |

Evidence from `rex events -s "$S" --json` while each TUI ran in its own tab (E5):

- Flywheel. For the block of the Flywheel tab, the stream had `process_changed` 3 times and `title_changed` 5 times. It had no `program_status_changed` and no `program_resume_changed`. At the end, `com.superlogical.terminal.program_status` gave `{"records":[]}` and `com.superlogical.terminal.program_resume_records` gave `{"records":[]}`.
- Claude. The stream had `program_status_changed` 6 times and `program_resume_changed` 1 time:

  ```json
  {"type":"session_event",…{"session_id":"session:01a2604b-05be-7de6-9663-556b142e1beb","event":{"type":"block_event",…{"block_id":"block:01a2604d-009b-706d-b341-c0ef36d3882a","creator_name":"com.superlogical.terminal","name":"program_status_changed",…{"id":"","record":{"state":"blocked","kind":"permission","app":"claude-code","effective_app":"claude-code","msg":"trust this folder","updated_at":"2026-12-10T06:13:09.368655-08:00","owner":{"pid":69833,"name":"2.1.332"}},"reason":"report"}}}}}
  {"type":"session_event",…{"session_id":"session:01a2604b-05be-7de6-9663-556b142e1beb","event":{"type":"block_event",…{"block_id":"block:01a2604d-009b-706d-b341-c0ef36d3882a","creator_name":"com.superlogical.terminal","name":"program_resume_changed",…{"records":[{"owner":{"pid":69833,"name":"2.1.332"},"program":"claude","cwd":"$PROJ","reported_at":"2026-12-10T14:13:18Z","chosen":true,"trusted":true,"rule":"claude"}],"reason":"report"}}}}}
  ```

  The root record went `blocked`, removed, `idle`, `working`, `done`, `working`, `done`. `program_resume_records` gave `"command":["claude","--resume","0607f4f2-0cfd-4e7e-a32f-4e54550d4962"]`. The OSC 7577 record comes from a hook. `rex skill status` gave `hook   current      ~/.claude-personal/settings.json`, and that file holds `"command": "/bin/sh -c 'rex __internal session-start --agent claude --feature-session-naming=false 2>/dev/null || true'"`. The Rex docs say "Claude Code | Yes | Rex's hook reports the session." The OSC 7501 reports come from Claude Code itself. This is inferred from two facts. The only Rex hook is the SessionStart hook. A report came at each turn and at the trust dialog.
- Codex. The stream had `program_status_changed` 7 times and no `program_resume_changed`:

  ```json
  {"type":"session_event",…{"session_id":"session:01a2604b-05be-7de6-9663-556b142e1beb","event":{"type":"block_event",…{"block_id":"block:01a2604b-f467-7c77-9b7f-0dcf80aba20f","creator_name":"com.superlogical.terminal","name":"program_status_changed",…{"id":"startup/trust","record":{"id":"startup/trust","state":"blocked","kind":"permission","app":"codex","effective_app":"codex","updated_at":"2026-12-10T06:12:06.940477-08:00","owner":{"pid":61572,"name":"codex"}},"reason":"report"}}}}}
  {"type":"session_event",…{"session_id":"session:01a2604b-05be-7de6-9663-556b142e1beb","event":{"type":"block_event",…{"block_id":"block:01a2604b-f467-7c77-9b7f-0dcf80aba20f","creator_name":"com.superlogical.terminal","name":"program_status_changed",…{"id":"","record":{"state":"idle","app":"codex","effective_app":"codex","updated_at":"2026-12-10T06:12:08.871659-08:00","owner":{"pid":61572,"name":"codex"}},"reason":"report"}}}}}
  ```

  The root record went `idle`, `working`, `done`, `idle`, `working`, `done`. `program_resume_records` gave `{"records":[]}`. `rex skill status` gave `hook   missing      ~/.codex/hooks.json`. The Rex docs say "Codex | No | Rex ships a rule, but nothing reports yet."

Rex also sends `child_exited` when the program of a tab stops. A tab that ran `sh -c 'sleep 3; exit 3'` gave `"name":"child_exited",…{"exit_code":3,"error":"exit status 3"}`.

## ACP as the common channel

### The ACP agents

| | Flywheel | Claude | Codex |
|---|---|---|---|
| Agent | `flywheel --headless` | `@agentclientprotocol/claude-agent-acp@0.116.0` | `@agentclientprotocol/codex-acp@2.13.0` |
| `protocolVersion` | 1 | 1 | 1 |
| `loadSession` | `true` | `true` | `true` |
| `sessionCapabilities` | `resume`, `close` | `additionalDirectories`, `close`, `delete`, `fork`, `list`, `options`, `resume`, `status`, `systemPrompt`, `title` | `resume`, `list`, `close`, `delete`, `fork`, `options`, `title`, `additionalDirectories`, `systemPrompt` |
| Modes from `session/new` | none | `default`, `acceptEdits`, `plan`, `auto`, `bypassPermissions` | `read-only`, `workspace-write`, `agent`, `agent-full-access` |
| Config options from `session/new` | `model`, `effort` | `model`, `effort`, `fast`, `ultracode`, `mode`, `agent` | `model`, `reasoning_effort`, `fast-mode`, `mode`, `collaboration_mode` |
| Slash commands from `available_commands_update` | 0 | 267 | 95 |
| "Reply with the word ok and nothing else." | `ok`, `end_turn`, 1898 ms | `ok`, `end_turn`, 4986 ms | `ok`, `end_turn`, 1866 ms |

Command: `bun spikes/acp-client.ts --cwd "$PROJ" --out runs/fw-prompt.jsonl --prompt 'Reply with the word ok and nothing else.' -- $FW`, and the same with `--list` for `$CL` and `$CX`. (E2, E3)

### What ACP does for each harness

ACP works on all three harnesses for a session that has no tab. On each harness, the runs used `session/new`, `session/prompt`, `session/load`, and `session/resume`, and got the updates of each turn. (E2, E4) ACP does not work as the common channel for a session that runs in a Rex tab. Only Flywheel lets the TUI and an ACP client use the same chat at the same time (E10):

| Harness | ACP `session/load` of the chat that the TUI has open |
|---|---|
| Flywheel | It works. The TUI shows the ACP turn at once. The next TUI turn knows the ACP turn. The ACP client gets the updates of TUI turns. |
| Claude, Code Mode on | It fails: `"Failed to resume session: This session was started in Code Mode (experimental), which is off in this run, so it can't be resumed. …"`. Code Mode is on in `~/.claude/settings.json` on this Mac: `"CLAUDE_CODE_EXPERIMENTAL_CODE_MODE": "1"`. |
| Claude, Code Mode off | It works, but the session forks. ACP gets `shared`. The TUI does not show the ACP turn. The next TUI turn lists only `ok`. The ACP client gets no update from the TUI turn. |
| Codex | It fails: `"This Codex session is in use by another Codex client (the Codex app, the CLI or an IDE extension). Close the session there or quit that client, then try again."` with `"reason":"thread_active_writer"`. |

Two more facts limit ACP for Claude and Codex:

- An ACP agent must start with the same environment as the tab. In a Rex tab on this Mac, `CLAUDE_CONFIG_DIR` is not set. When the ACP agent had `CLAUDE_CONFIG_DIR=~/.claude-personal`, `claude --resume bb4e435d-410c-47b2-bd8b-52913bb787b2` in a tab gave `No conversation found with session ID: bb4e435d-410c-47b2-bd8b-52913bb787b2`. With the same environment, the TUI opened the ACP session `795d71ea-08c8-4bf0-9b6d-59e28dfce7b0` and answered `⏺ ok`. (E9)
- "Needs the user" reaches an ACP client only when the client declares `"elicitation":{"form":{}}`. Without it, the Claude agent replied `The question tool is not available in this session.`, and the Codex turn gave no response in 90 s. With it, both agents sent `elicitation/create`. (E12)

## The Flywheel TUI and an ACP client in one chat

Issue #2 quotes Flywheel rule PI-AGENT-135: the TUI and an ACP client can share one project. The run shows that they can also use the same chat at the same time.

Command: `bun spikes/shared-chat.ts --harness flywheel --session "$S" --cwd "$PROJ" --out runs`

1. The script opened `flywheel` in a tab and typed "Reply with the word ok and nothing else." The TUI showed `• ok`.
2. `flywheel events search --type chat.tree.created --since <start> --json` gave the chat `04f6829ec2fe`.
3. A second process, `flywheel --headless`, sent `session/load` for `04f6829ec2fe`. It replayed `user_message_chunk` 1 and `agent_message_chunk` 1, which is the TUI turn.
4. It sent `session/prompt` "Reply with the word shared and nothing else." It got `shared` and `end_turn`. The TUI showed `• shared` in the same chat.
5. The script typed "List every word you replied with in this chat, in order, separated by spaces." in the TUI. The TUI showed `• ok shared`.
6. While the TUI ran that turn, the ACP client got `agent_message_chunk` with the text `ok shared`. It got no message that marks the end of a turn that the TUI started.

An earlier run of the same test, with the chat `3bd201c340c3`, gave the same result.

## Built-in features through ACP

| Feature | Flywheel | Claude | Codex |
|---|---|---|---|
| Plan mode | Not in the ACP agent. `session/new` gave no modes and only the `model` and `effort` config options. | Yes. `{"method":"session/set_mode","params":{…,"modeId":"plan"}}` gave `{}`. The prompt "Create a file named plan-claude.txt that contains the word hi." gave `session/request_permission` for `"name":"ExitPlanMode"` ("Approve Plan"), then for `"title":"Write plan-claude.txt"`. | Yes. `session/set_config_option` `collaboration_mode=plan` gave `ok`. The same prompt gave `session/request_permission` with `"kind":"switch_mode",…"title":"Implement this plan?"`. |
| Skills | Yes, by name in the prompt. "Run the spike-ok skill." gave `"title":"Load Skill spike-ok"` and `skill loaded`. The TUI did not start a turn for `/spike-ok`. | Yes, as slash commands. The prompt `/spike-ok` gave `skill loaded`. | Yes, as `$` mentions. The prompt `$spike-ok` gave `skill loaded`. |
| Subagents | Yes, as a plain tool call: `"title":"Subagent","kind":"other","rawInput":{"tool":"subagent"}`. No `subagent_update`. | Yes, as ACP child sessions: `subagent_update` and `session_message`. | Yes, as ACP child sessions: `subagent_update` and `session_message`. |
| Worktrees | When the prompt asks for one. The agent loaded `worktree-lifecycle` and ran `git worktree add --detach ../proj-pwd-wt HEAD`, then removed the worktree. | Yes, one for each subagent with `isolation` `worktree`. On this Mac, the WorktreeCreate hook of the `worktrunk` plugin picks the folder `~/.worktrunk/worktrees/proj.agent-a994d610b2942532d`. | When the prompt asks for one. The subagent cwd is `$PROJ` by default. |

The spike made the test skill `spike-ok` in `$PROJ/.claude/skills`, `$PROJ/.agents/skills`, and `$PROJ/.flywheel/skills`. Its body is "Reply with the words skill loaded and nothing else."
The TUI runs gave the same results: `claude --model sonnet /spike-ok` gave `⏺ skill loaded`, and `codex -C "$PROJ" '$spike-ok'` gave `• skill loaded`. (E6, E14)

## A fresh context for a PR review

The spike tested two ways for each harness. The test told the agent "Remember the code word PELICAN. Reply with the word ok and nothing else." Then it cleared the context and asked "What is the code word? If you do not know it, reply with the word unknown and nothing else." (E15)

| Way | Flywheel | Claude | Codex |
|---|---|---|---|
| A clear of the session: type `/clear` in the tab | `• unknown`. The TUI made a new chat: the footer went from `3 sessions` to `4 sessions`. | `⏺ unknown`. The OSC 7577 record changed from `claude --resume 0c2d962e-19b3-4af2-abf4-c5617c922103 --model sonnet` to `claude --resume 3c295672-561e-497c-9857-a049f8d511ae --model sonnet`. | `• unknown` |
| A new session in a new Rex tab | `• unknown`. The chat existed 314 ms after the tab opened, from `chat.tree.created`. | `⏺ unknown`. The first `idle` record came 2.2 s after the tab opened. | `• unknown`. The first `idle` record came 2.8 s after the tab opened. |

Both ways give a fresh context on all three harnesses. The recommendation is a new session in a new Rex tab, and then a close of the old tab. The reasons come from the runs:

- It is the `start` operation. The contract needs no seventh operation, and the core needs no clear command of a harness.
- The session ID is known before the review starts. A `/clear` makes a new ID that the adapter must find again: Claude got a new session ID, and Flywheel got a new chat.
- No state of the earlier review stays in the process.

The cost is about 2 to 3 s of start time and one tab open and one tab close. The tab count stays at one, because the old tab closes.

## Evidence

### E1. Setup

```sh
rex new lander-spike -c "$PROJ" --window base --json
git -C "$PROJ" init -q
echo '# spike project' > "$PROJ/README.md"
git -C "$PROJ" add README.md
git -C "$PROJ" -c user.name=spike -c user.email=spike@example.invalid commit -qm init
```

The first ACP `initialize` of Flywheel, as sent and received:

```json
{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false,"subagents":{}},"clientInfo":{"name":"lander-spike","version":"0.0.0"}}}
{"jsonrpc":"2.0","id":0,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true,"sessionCapabilities":{"resume":{},"close":{}}},"agentInfo":{"name":"flywheel","title":"Flywheel","version":"0.1.5"},"authMethods":[]}}
```

### E2. ACP initialize and a first prompt

```sh
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/fw-prompt.jsonl --prompt 'Reply with the word ok and nothing else.' -- $FW
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/cl-prompt.jsonl --list --prompt 'Reply with the word ok and nothing else.' -- $CL
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/cx-prompt.jsonl --list --prompt 'Reply with the word ok and nothing else.' -- $CX
```

Flywheel:

```json
{"jsonrpc":"2.0","id":2,"method":"session/prompt","params":{"sessionId":"ce0b03ab4e0a","prompt":[{"type":"text","text":"Reply with the word ok and nothing else."}]}}
{"jsonrpc":"2.0","id":2,"result":{"stopReason":"end_turn","usage":{"totalTokens":6,"inputTokens":31556,"outputTokens":4,"thoughtTokens":0,"cachedReadTokens":0,"cachedWriteTokens":31554}}}
```

The `sessionCapabilities` of the Claude agent:

```json
{"additionalDirectories":{},"close":{},"delete":{},"fork":{},"list":{},"options":{},"resume":{},"status":{},"systemPrompt":{"mode":{"override":{}}},"title":{}}
```

The `_meta` of the Claude agent includes `{"promptQueueing":true}` in `agentCapabilities`.

The `sessionCapabilities` and `authMethods` of the Codex agent:

```json
{"resume":{},"list":{},"close":{},"delete":{},"fork":{},"options":{},"title":{},"additionalDirectories":{},"systemPrompt":{}}
["api-key","chat-gpt"]
```

The replies: Flywheel `"ok"`, Claude `"ok"`, Codex `"ok"`. Each `stopReason` was `end_turn`.

### E3. ACP session setup

The summary that `acp-client.ts` printed for `session/new`, cut to the modes and the config options:

```text
Flywheel: {"configOptions":[{"id":"model","current":"claude-opus-5.5"},{"id":"effort","current":"medium"}]}
Claude:   {"modes":{"current":"auto","available":["default","acceptEdits","plan","auto","bypassPermissions"]},"configOptions":[{"id":"model","current":"fable"},{"id":"effort","current":"high"},{"id":"fast","current":"off"},{"id":"ultracode","current":"off"},{"id":"mode","current":"auto"},{"id":"agent","current":"default"}]}
Codex:    {"modes":{"current":"agent","available":["read-only","workspace-write","agent","agent-full-access"]},"configOptions":[{"id":"model","current":"gpt-6.2-sol"},{"id":"reasoning_effort","current":"medium"},{"id":"fast-mode","current":"off"},{"id":"mode","current":"agent"},{"id":"collaboration_mode","current":"default"}]}
```

### E4. Resume and load over ACP

```sh
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/fw-resume.jsonl --resume ce0b03ab4e0a --prompt 'What word did you reply with in your first answer of this chat? Reply with that word only.' -- $FW
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/fw-load.jsonl --load ce0b03ab4e0a --prompt 'Reply with the word three and nothing else.' -- $FW
```

`session/resume` replayed no updates. The reply was `ok`. `session/load` replayed the history before it answered:

```json
{"jsonrpc":"2.0","id":1,"method":"session/load","params":{"sessionId":"ce0b03ab4e0a","cwd":"$PROJ","mcpServers":[]}}
{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ce0b03ab4e0a","update":{"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"Reply with the word ok and nothing else."}}}}
{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ce0b03ab4e0a","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"ok"}}}}
{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ce0b03ab4e0a","update":{"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"What word did you reply with in your first answer of this chat? Reply with that word only."}}}}
{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ce0b03ab4e0a","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"ok"}}}}
```

The reply after `session/load` was `three`.

The same methods on Claude and Codex, for sessions that no TUI had open:

```sh
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/cl-resume.jsonl --resume 795d71ea-08c8-4bf0-9b6d-59e28dfce7b0 --config model=haiku --prompt 'What word did you reply with in your first answer of this chat? Reply with that word only.' -- $CL
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/cx-resume.jsonl --resume 01a2604c-1628-76e1-b0e6-4c6abbfc3dcd --prompt 'What word did you reply with in your first answer of this chat? Reply with that word only.' -- $CX
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/cx-load.jsonl --load 01a2604a-30b7-7183-93a5-dc9047cde778 --prompt 'Reply with the word four and nothing else.' -- $CX
```

The replies were `ok`, `ok`, and `four`, each with `end_turn`. The Codex `session/load` replayed `user_message_chunk` 2 times and `agent_message_chunk` 2 times. The Claude `session/load` is in E10 (`claude-plain`).

### E5. The TUIs in Rex tabs

```sh
bun spikes/rex-tab.ts --session "$S" --name flywheel --cwd "$PROJ" --out runs/tab-flywheel.jsonl --settle 8 --max 120 --type 'Reply with the word ok and nothing else.' --type 'Reply with the word two and nothing else.' -- flywheel
bun spikes/rex-tab.ts --session "$S" --name claude --cwd "$PROJ" --out runs/tab-claude.jsonl --settle 8 --max 120 --keep --type '\e[B' --type 'Reply with the word two and nothing else.' -- claude 'Reply with the word ok and nothing else.'
bun spikes/rex-tab.ts --session "$S" --name codex --cwd "$PROJ" --out runs/tab-codex.jsonl --settle 8 --max 120 --type '' --type 'Reply with the word two and nothing else.' -- codex -C "$PROJ" 'Reply with the word ok and nothing else.'
```

Each `--type` text goes in with `com.superlogical.terminal.write`, and then `\r` goes in 400 ms later. `\e[B` is the down arrow. Claude in a new folder showed its trust dialog first:

```text
 Claude Code'll be able to read, edit, and execute files here.
 Security guide
 ❯ No, exit
   Yes, I trust this folder
 Enter to confirm · Esc to cancel
```

In the first Claude run, the script pressed Enter on this dialog, and Claude exited. The run above pressed the down arrow first. After the second `--type`, the tabs showed:

```text
Flywheel:
   ┃ Reply with the word two and nothing else.                                █
   ┃                                                                          █
                                                                              █
   • two                                                                      █
╭─────────────────────────────────────── 1 needs you · claude-opus-5.5 medium ─╮
│                                                                              │
│  >   Send a message (ctrl+n for fresh chat)                                  │
│                                                                              │
╰─ ◌ Idle ───────────────── ctrl+n new · ctrl+w close tab · ctrl+s 2 sessions ─╯

Claude:
⏺ two
✻ Cogitated for 3s · done 6:13 AM
  No Chrome or computer use: exit and run CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=…
────────────────────────────────────────────────────────────────────────────────
❯ 
────────────────────────────────────────────────────────────────────────────────

Codex:
  Worked for 2s • 6:12 AM
› Reply with the word two and nothing else.
• two
  Worked for 1s • 6:12 AM
────────────────────────────────────────────────────────────────────────────────
› Ask Codex to do anything
────────────────────────────────────────────────────────────────────────────────
```

The events of these runs are in the section "Rex OSC 7501 and OSC 7577".

### E6. Claude start with a known session ID, and skills in the TUIs

```sh
bun spikes/rex-tab.ts --session "$S" --name diag-new-claude --cwd "$PROJ" --out runs/tab-diag-new-claude.jsonl --settle 8 --max 120 -- sh -c "claude --session-id 4d41e0bd-00a7-4c4c-a5dd-e1dce909234d --model sonnet 'What is the code word? If you do not know it, reply with the word unknown and nothing else.'; echo EXIT=\$?; sleep 20"
```

Output: the tab showed `⏺ unknown`, and `program_resume_records` gave `claude --resume 4d41e0bd-00a7-4c4c-a5dd-e1dce909234d --model sonnet`. An earlier run with another new UUID and without `sh -c` exited before the first screen capture, and the capture was empty. The cause of that exit is not known.

```sh
bun spikes/rex-tab.ts --session "$S" --name skill-claude --cwd "$PROJ" --out runs/tab-skill-claude.jsonl --settle 8 --max 120 -- claude --model sonnet /spike-ok
bun spikes/rex-tab.ts --session "$S" --name skill-codex --cwd "$PROJ" --out runs/tab-skill-codex.jsonl --settle 8 --max 120 -- codex -C "$PROJ" '$spike-ok'
bun spikes/rex-tab.ts --session "$S" --name skill-flywheel --cwd "$PROJ" --out runs/tab-skill-flywheel.jsonl --settle 8 --max 120 --type /spike-ok --type '' -- flywheel
```

Output: Claude `⏺ skill loaded`. Codex `• skill loaded`. Flywheel kept `> /spike-ok` in its input box after both Enter keys and started no turn.

### E7. Flywheel start

```sh
bun spikes/flywheel-start.ts --session "$S" --cwd "$PROJ" --out runs
```

Output, cut:

```json
{"since":"2026-12-10T14:29:57.501Z","created":[{"type":"chat.tree.created","sessionId":"f51214a94e1d",…{"conversationId":"45f1e7e53359","createdAt":"2026-12-10T14:29:57.815Z"}}],"chatId":"f51214a94e1d","acpReply":{"reply":"started","stopReason":"end_turn"}}
```

```text
   ┃ Reply with the word started and nothing else.                            █
   ┃                                                                          █
                                                                              █
   • started                                                                  █
╭──────────────────────────────────────── 6 need you · claude-opus-5.5 medium ─╮
```

The TUI makes its chat when it starts, before the first prompt. `flywheel 'Reply with the word ok and nothing else.'` gave `Unknown subcommand or argument: Reply with the word ok and nothing else.` and exit 1, so the TUI takes no first prompt on the command line.

### E8. Resume in a new tab

```sh
bun spikes/rex-tab.ts --session "$S" --name claude-resume --cwd "$PROJ" --out runs/tab-claude-resume.jsonl --settle 8 --max 120 --type 'What word did you reply with in your first answer of this chat? Reply with that word only.' -- claude --resume 0607f4f2-0cfd-4e7e-a32f-4e54550d4962 --model sonnet
bun spikes/rex-tab.ts --session "$S" --name codex-resume --cwd "$PROJ" --out runs/tab-codex-resume.jsonl --settle 8 --max 120 --type 'What word did you reply with in your first answer of this chat? Reply with that word only.' -- codex resume 01a2604c-1628-76e1-b0e6-4c6abbfc3dcd
```

The Claude ID came from the OSC 7577 record of the run in E5. The Codex ID came from `~/.codex/session_index.jsonl`, for the spike only. The tab of the first run was closed before each resume. Output:

```text
Claude:
  that word only.
⏺ ok
✻ Sautéed for 3s · done 6:14 AM
  No Chrome or computer use: exit and run CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=…

Codex:
› What word did you reply with in your first answer of this chat? Reply with
  that word only.
• ok
```

Flywheel has no resume flag:

```sh
bun spikes/rex-tab.ts --session "$S" --name fw-resume-flag --cwd "$PROJ" --out runs/tab-fw-resume-flag.jsonl --settle 8 --max 120 -- sh -c 'flywheel --resume 3bd201c340c3; echo EXIT=$?; sleep 15'
```

```text
Unknown option: --resume

Usage: flywheel [options]
       flywheel <subcommand> [args]
…
EXIT=1
```

### E9. Session IDs that ACP makes

The TUI of Claude and of Codex can open a session that the ACP agent made, when the session has one turn:

```sh
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/cl-prompt-tabenv.jsonl --config model=haiku --prompt 'Reply with the word ok and nothing else.' -- $CL
bun spikes/rex-tab.ts --session "$S" --name tui-acp-claude --cwd "$PROJ" --out runs/tab-tui-acp-claude.jsonl --settle 8 --max 120 --type 'What word did you reply with in your first answer of this chat? Reply with that word only.' -- claude --resume 795d71ea-08c8-4bf0-9b6d-59e28dfce7b0 --model sonnet
bun spikes/rex-tab.ts --session "$S" --name tui-acp-codex --cwd "$PROJ" --out runs/tab-tui-acp-codex.jsonl --settle 8 --max 120 --type 'What word did you reply with in your first answer of this chat? Reply with that word only.' --type '' -- codex resume 01a2604a-30b7-7183-93a5-dc9047cde778
```

Output: Claude `⏺ ok`, with the OSC 7577 record `claude --resume 795d71ea-08c8-4bf0-9b6d-59e28dfce7b0 --model sonnet`. Codex `• ok`. The Codex thread `01a2604a-30b7-7183-93a5-dc9047cde778` is the `sessionId` that `session/new` gave in E2.

Before `acp-client.ts` removed `CLAUDE_CONFIG_DIR` from the environment of the agent, the same resume of the ACP session `bb4e435d-410c-47b2-bd8b-52913bb787b2` gave:

```text
No conversation found with session ID: bb4e435d-410c-47b2-bd8b-52913bb787b2
EXIT=1
```

A Codex thread with no turn does not open:

```sh
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/cx-new-only.jsonl --new -- $CX
bun spikes/rex-tab.ts --session "$S" --name codex-resume-empty --cwd "$PROJ" --out runs/tab-codex-resume-empty.jsonl --settle 6 --max 120 -- sh -c "codex resume 01a26061-8d44-7460-a6b2-ba8c56f2d77c 'Reply with the word ok and nothing else.'; echo EXIT=\$?; sleep 15"
```

```text
ERROR: No saved session found with ID 01a26061-8d44-7460-a6b2-ba8c56f2d77c. Run
`codex resume` without an ID to choose from existing sessions.
EXIT=1
```

ACP `session/list` on the Codex agent lists the threads that the TUI made:

```sh
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/cx-list.jsonl --list -- $CX
```

```json
{"sessionId":"01a2605f-23eb-7460-b238-a21e0bb356c4","cwd":"$PROJ","title":"Reply with ok","updatedAt":"2026-12-10T14:33:34.000Z"}
{"sessionId":"01a2605b-3c27-75b2-bfbe-8dd60f24dc73","cwd":"$PROJ","title":"Load spike-ok skill","updatedAt":"2026-12-10T14:28:48.000Z"}
…
```

The first entry is the thread of the Codex TUI in E10. The entry `01a26058-192f-7e30-b982-a66ae2dc5fb9` is the thread of an earlier `codex-queue.ts` run.

### E10. The TUI and an ACP client in one chat

```sh
bun spikes/shared-chat.ts --harness flywheel --session "$S" --cwd "$PROJ" --out runs
bun spikes/shared-chat.ts --harness claude --session "$S" --cwd "$PROJ" --out runs
bun spikes/shared-chat.ts --harness claude-plain --session "$S" --cwd "$PROJ" --out runs
bun spikes/shared-chat.ts --harness codex --session "$S" --cwd "$PROJ" --out runs
```

`claude-plain` starts the TUI with `--settings '{"env":{"CLAUDE_CODE_EXPERIMENTAL_CODE_MODE":"0"}}'` and the ACP agent with `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=0`. Output, cut by the record:

```text
flywheel:
  chat ID: 04f6829ec2fe
  ACP session/load: ok, replayed {"user_message_chunk":1,"agent_message_chunk":1}
  ACP reply: "shared"
  TUI after the ACP prompt:
    ┃ Reply with the word shared and nothing else.
    ┃
    • shared
  TUI after "List every word…":
    • ok shared
  ACP updates during the TUI turn: {"usage_update":2,"agent_message_chunk":1}

claude:
  chat ID: 6fd1f786-8bc7-4339-beef-10f284ab28f1
  ACP session/load: {"code":-32603,"message":"Internal error","data":{"details":"Claude Code returned an error result: Failed to resume session: This session was started in Code Mode (experimental), which is off in this run, so it can't be resumed. To resume it, set CLAUDE_CODE_EXPERIMENTAL_CODE_MODE to 1 in the env block of --settings (the Agent SDK's settings option)."}}
  ACP reply: {"code":-32002,"message":"Resource not found","data":{"sessionId":"6fd1f786-8bc7-4339-beef-10f284ab28f1"}}
  TUI after the ACP prompt:
    ❯ Reply with the word ok and nothing else.
    ⏺ ok
    ❯
  TUI after "List every word…":
    ⏺ ok
  ACP updates during the TUI turn: {}

claude-plain:
  chat ID: bb07195e-e3b9-4fca-90e5-ebeb057a0c5b
  ACP session/load: ok, replayed {"user_message_chunk":1,"agent_message_chunk":1,"available_commands_update":3}
  ACP reply: "shared"
  TUI after the ACP prompt:
    ⏺ ok
    ❯
  TUI after "List every word…":
    ⏺ ok
  ACP updates during the TUI turn: {}

codex:
  chat ID: 01a2605f-23eb-7460-b238-a21e0bb356c4
  ACP session/load: {"code":-32600,"message":"Invalid request: This Codex session is in use by another Codex client (the Codex app, the CLI or an IDE extension). Close the session there or quit that client, then try again.","data":{"reason":"thread_active_writer","threadId":"01a2605f-23eb-7460-b238-a21e0bb356c4","details":"thread 01a2605f-23eb-7460-b238-a21e0bb356c4 already has an active writer"}}
  ACP reply: {"code":-32002,"message":"Session 01a2605f-23eb-7460-b238-a21e0bb356c4 not found","data":{"sessionId":"01a2605f-23eb-7460-b238-a21e0bb356c4"}}
  TUI after the ACP prompt:
    • ok
    Worked for 2s • 6:33 AM
    › Ask Codex to do anything
  TUI after "List every word…":
    • ok
  ACP updates during the TUI turn: {}
```

### E11. Deliver while the session works

Over ACP, `--during` sends a second `session/prompt` on the same connection when the first turn shows work:

```sh
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/fw-during.jsonl --prompt 'Run the shell command sleep 6, then reply with the word ok and nothing else.' --during 'Reply with the word two and nothing else.' -- $FW
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/cl-during.jsonl --config model=haiku --prompt 'Run the shell command sleep 6, then reply with the word ok and nothing else.' --during 'Reply with the word two and nothing else.' -- $CL
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/cx-during.jsonl --prompt 'Run the shell command sleep 6, then reply with the word ok and nothing else.' --during 'Reply with the word two and nothing else.' -- $CX
```

Flywheel refused the second prompt:

```json
{"jsonrpc":"2.0","id":3,"error":{"code":-32600,"message":"A prompt is already running in this session"}}
```

Claude and Codex queued it. Both prompts ended with `end_turn`. The text that each agent sent in the whole run:

```text
Claude: two
Codex:  I’ll run `sleep 6`.oktwo
```

Two Flywheel processes on one chat. Process A sends a prompt that sleeps. Process B starts 5 s later and sends a second prompt:

```sh
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/fw-two-base.jsonl --prompt 'Reply with the word ok and nothing else.' -- $FW
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/fw-two-a.jsonl --load 062b893c8a76 --prompt 'Run the shell command sleep 8, then reply with the word ok and nothing else.' -- $FW &
sleep 5; bun spikes/acp-client.ts --cwd "$PROJ" --out runs/fw-two-b.jsonl --load 062b893c8a76 --prompt 'Reply with the word two and nothing else.' -- $FW
```

Both processes got the same end of the one turn. The `ok` chunk is the replay of the first turn:

```json
{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"062b893c8a76","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"ok"}}}}
{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"062b893c8a76","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"two"}}}}
{"jsonrpc":"2.0","id":2,"result":{"stopReason":"end_turn","usage":{"totalTokens":75,"inputTokens":94930,"outputTokens":65,"thoughtTokens":0,"cachedReadTokens":89656,"cachedWriteTokens":5264}}}
```

An earlier version of `shared-chat.ts` had a fault: it picked the newest chat, and that chat belonged to the `fw-during` run. Its `shared` prompt went into the running turn of `fw-during`, and `fw-during` got the reply `shared`. The two-process run above repeats that test on purpose.

In the TUIs, `--gap 4` types the second text 4 s after the first, while the harness works:

```sh
bun spikes/rex-tab.ts --session "$S" --name busy-flywheel --cwd "$PROJ" --out runs/tab-busy-flywheel.jsonl --settle 8 --max 120 --gap 4 --type 'Run the shell command sleep 8, then reply with the word ok and nothing else.' --type 'Reply with the word two and nothing else.' -- flywheel
bun spikes/rex-tab.ts --session "$S" --name busy-claude --cwd "$PROJ" --out runs/tab-busy-claude.jsonl --settle 8 --max 120 --gap 4 --type 'Run the shell command sleep 8, then reply with the word ok and nothing else.' --type 'Reply with the word two and nothing else.' -- claude --model sonnet
bun spikes/rex-tab.ts --session "$S" --name busy-codex --cwd "$PROJ" --out runs/tab-busy-codex.jsonl --settle 8 --max 120 --gap 4 --type 'Run the shell command sleep 8, then reply with the word ok and nothing else.' --type 'Reply with the word two and nothing else.' -- codex -C "$PROJ"
```

Flywheel, while it worked, showed `>   Send a message to the running turn · esc to interrupt` and then `• two`. Claude put both prompts in one turn:

```text
❯ Run the shell command sleep 8, then reply with the word ok and nothing else.
  Reply with the word two and nothing else.
  Thought for 3s, ran 1 shell command
⏺ two
✻ Crunched for 16s · done 6:22 AM
```

Codex ran the second text as a new turn after the first. The tab showed `• ok`, `Worked for 14s`, then `• two`, `Worked for 1s`.

`codex queue` sends a message to a Codex TUI in a tab. It worked when the TUI was idle and when it worked:

```sh
bun spikes/codex-queue.ts --session "$S" --cwd "$PROJ"
bun spikes/codex-queue.ts --session "$S" --cwd "$PROJ" --prompt 'Run the shell command sleep 8, then reply with the word ok and nothing else.' --wait 8
```

The first run gave `Queued message 01a2606b-2e08-70e0-92a8-3475f8d4e9b3 for thread 01a2606a-f8d6-7870-8c91-6a8926c2d1cd.`, and the tab then showed `• queued`. Output of the second run, cut:

```text
queued.stdout: Queued message 01a26063-d474-7a70-b47b-be72ddd90c84 for thread 01a26063-b884-77f0-b126-ad51036e16cd.
before:
• I’ll run sleep 8.
    ▸ Running sleep 8
Working (6s • esc to interrupt) · 1 background terminal running · /ps to view ·…
after:
• ok
› Reply with the word queued and nothing else.
• queued
  Worked for 1s • 6:38 AM
```

### E12. Status details

The typed turn facts of Flywheel for the chat of E10 (first run):

```sh
flywheel events search --session 3bd201c340c3 --type chat.turn --json --limit 10
```

```json
{"type":"chat.turn.started","sessionId":"3bd201c340c3","timestamp":1796912360312,…{"conversationId":"740579bbdc5a"}}
{"type":"chat.turn.stopped","sessionId":"3bd201c340c3","timestamp":1796912361897,…{"conversationId":"740579bbdc5a","ending":{"kind":"completed"},"finalEntryId":"8ed5dcbf","firstLine":"ok"}}
…
```

The prompt "Use your tool that asks the user a question. Ask: Which color do you want? The options are red and blue. Then reply with the answer and nothing else." on each ACP agent:

```sh
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/fw-question.jsonl --prompt '<question prompt>' --timeout 90 -- $FW
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/cl-question.jsonl --config model=haiku --prompt '<question prompt>' --timeout 90 -- $CL
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/cx-question.jsonl --prompt '<question prompt>' --timeout 90 -- $CX
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/cl-question-elicit.jsonl --elicit --config model=haiku --prompt '<question prompt>' --timeout 90 -- $CL
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/cx-question-elicit.jsonl --elicit --prompt '<question prompt>' --timeout 90 -- $CX
```

Flywheel sent a tool call, then `end_turn`:

```json
{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"aeec9b9d3500","update":{"sessionUpdate":"tool_call","toolCallId":"toolu_0197YdAPQZx7rYbXpcgAfepC","title":"Ask User","kind":"other","status":"pending","rawInput":{"tool":"ask_user"}}}}
```

Its store got a typed fact:

```sh
flywheel events search --session aeec9b9d3500 --type agent_input.requested --json
```

```json
{"type":"agent_input.requested","sessionId":"aeec9b9d3500",…{"interactionId":"toolu_0197YdAPQZx7rYbXpcgAfepC","request":[{"question":"Which color do you want?","header":"Color","choices":[{"kind":"option","choiceId":"choice-1","label":"red"},{"kind":"option","choiceId":"choice-2","label":"blue"},{"kind":"freeform","label":"Other"}],"multiSelect":false}]}}
```

The store has `chat.turn.started` for that chat and no `chat.turn.stopped`.

Without `--elicit`, Claude replied `"The question tool is not available in this session. A search for it found no match. I can ask in chat instead:"`. Codex gave `{"message":"no response to session/prompt in 90000 ms"}`. With `--elicit`, both agents sent `elicitation/create`:

```text
Claude: {"mode":"form","sessionId":"d75a9a55-779c-47e2-8a84-6ac459bf9c0f","toolCallId":"toolu_01GLgnp7fgacupV2WpQHotYo","message":"Which color do you want?","requestedSchema":{"type":"object","properties":{"question_0":{"type":"…
Codex:  {"sessionId":"01a2605a-d740-7533-a1c1-4483bfcd8fae","mode":"form","message":"Codex keeps working while you answer. Your answer continues the conversation.","requestedSchema":{"type":"object","properties":{"question_0":{"…
```

### E13. Ask

```sh
flywheel --headless --task 'Reply with the word ok and nothing else.' --disable-tool write --disable-tool edit --disable-tool bash --disable-tool code --jsonl
```

```json
{"kind":"chat.terminal","completed":true,"finalMessage":"ok","costUsd":0.068536,"tools":["mcp__runtime__checkpoint_decide","mcp__runtime__checkpoint_read","mcp__runtime__checkpoint_replace","mcp__runtime__list","mcp__runtime__papercut_dispose","mcp__runtime__papercut_log","mcp__runtime__process","mcp__runtime__read","mcp__runtime__recall","mcp__runtime__search"]}
```

With `--disable-tool process` added, the run gave `Headless task error: Unknown active first-party tool: process` and exit 1.

```sh
env -i HOME="$HOME" USER="$USER" LOGNAME="$USER" PATH="$PATH" SHELL=/bin/zsh TMPDIR="$TMPDIR" CLAUDE_CONFIG_DIR=~/.claude-personal claude -p --model haiku --tools Read,Grep,Glob --no-session-persistence --output-format json 'Reply with the word ok and nothing else.'
```

```json
{"type":"result","subtype":"success","result":"ok","stop_reason":"end_turn","total_cost_usd":0.311662,"cache_creation_input_tokens":311651,"duration_ms":8781}
```

The large cache write comes from the skills and plugins that this Mac loads into each Claude session.

```sh
codex exec -s read-only --ephemeral --json 'Reply with the word ok and nothing else.'
```

```text
Reading additional input from stdin...
{"type":"thread.started","thread_id":"01a26055-326a-7322-a101-981b34853ddc"}
{"type":"turn.started"}
{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"ok"}}
{"type":"turn.completed","usage":{"input_tokens":23932,"cached_input_tokens":13696,"cache_write_input_tokens":0,"output_tokens":5,"reasoning_output_tokens":0}}
```

`codex exec` also printed this warning:

```text
WARNING: This thread is configured to ask a human for approval. `codex exec` runs non-interactively and immediately rejects approval requests it receives.
```

### E14. Built-in features through ACP

Plan mode:

```sh
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/cl-plan.jsonl --config model=haiku --mode plan --prompt 'Create a file named plan-claude.txt that contains the word hi.' -- $CL
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/cx-plan.jsonl --config collaboration_mode=plan --prompt 'Create a file named plan-codex.txt that contains the word hi.' -- $CX
```

```json
{"jsonrpc":"2.0","id":2,"method":"session/set_mode","params":{"sessionId":"ba6d16a0-f122-4657-a870-dbecdf35afeb","modeId":"plan"}}
{"jsonrpc":"2.0","id":0,"method":"session/request_permission","params":{"toolCall":{"toolCallId":"toolu_01XSBSA1qbrno2UfBmrD27VY","name":"ExitPlanMode","status":"pending","rawInput":{"plan":"# Plan: create plan-claude.txt\n\n## Context\nThe user wants a file n…
{"jsonrpc":"2.0","id":0,"method":"session/request_permission","params":{"sessionId":"01a26050-fd9e-70c2-ab14-17411e0c500a","toolCall":{"toolCallId":"plan-review:01a26051-1185-73d1-b41f-4b9303b70566","kind":"switch_mode","status":"pending","title":"Implement this plan?","rawInput":{"plan":"## Create …
```

The spike client approved each request, so both files exist after the runs. The plan approval is a `session/request_permission`, which is a "needs the user" signal.

Skills:

```sh
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/cl-skill.jsonl --config model=haiku --prompt /spike-ok -- $CL
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/cx-skill.jsonl --prompt '$spike-ok' -- $CX
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/fw-skill.jsonl --prompt 'Run the spike-ok skill.' -- $FW
```

Replies: Claude `"skill loaded"`, Codex `"skill loaded"`, Flywheel `"skill loaded"`. Flywheel loaded the skill with a tool call:

```json
{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"5633f61b1463","update":{"sessionUpdate":"tool_call","toolCallId":"toolu_01HLGc74UmLbHfoBx654N47Z","title":"Read Skill","kind":"read","status":"pending","rawInput":{"tool":"skill"}}}}
{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"5633f61b1463","update":{"sessionUpdate":"tool_call_update","toolCallId":"toolu_01HLGc74UmLbHfoBx654N47Z","status":"in_progress","title":"Load Skill spike-ok","rawInput":{"tool":"skill"}}}}
```

Subagents and worktrees:

```sh
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/cl-subagent.jsonl --config model=haiku --prompt 'Use the Agent tool with isolation set to worktree. The subagent runs the shell command pwd. Reply with the path that the subagent printed and nothing else.' -- $CL
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/cx-subagent.jsonl --prompt 'Spawn one subagent. The subagent runs the shell commands pwd and git rev-parse --show-toplevel. Reply with what the subagent printed and nothing else. If you cannot spawn a subagent, reply with the words no subagent.' -- $CX
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/cx-subagent-worktree.jsonl --prompt 'Spawn one subagent. The subagent runs git worktree add --detach ../proj-cx-wt, then runs pwd inside ../proj-cx-wt, then runs git worktree remove ../proj-cx-wt. Reply with the path that pwd printed and nothing else.' -- $CX
bun spikes/acp-client.ts --cwd "$PROJ" --out runs/fw-subagent.jsonl --prompt 'Delegate to one subagent. The subagent runs the shell command pwd in its own git worktree. Reply with the path that the subagent printed and nothing else. If you have no tool that starts a subagent, reply with the words no subagent.' -- $FW
```

```text
Claude: {"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"eef83078-6a79-4d3f-aa08-bf796d41497a","update":{"sessionUpdate":"subagent_update","sessionId":"a994d610b2942532d","cwd":"~/.worktrunk/worktrees/proj.agent-a994d610b2942532d"}}}
Codex:  {"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"01a26050-fd19-79b2-bbb3-c25837065963","update":{"sessionUpdate":"subagent_update","sessionId":"01a26050-fd19-79b2-bbb3-c25837065963:subagent:01a26051-1f69-7f51-9083-818d991bd472","cwd":"$PROJ"}}}
Flywheel: {"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"1c60034f246d","update":{"sessionUpdate":"tool_call","toolCallId":"toolu_014DvhpDuhRdikhLWQx5nmLQ","title":"Subagent","kind":"other","status":"pending","rawInput":{"tool":"subagent"}}}}
```

The tool calls of the Flywheel run, by title, in order:

```text
Load Skill worktree-lifecycle
Bash
Bash git rev-parse HEAD && git worktree add --detach ../proj-pwd-wt HEAD && cd ../proj-pwd-wt && pwd -P && pwd
Bash git -C ../proj-pwd-wt status --porcelain && git worktree remove ../proj-pwd-wt && git worktree list
```

The Claude turn ended before its subagent finished, with the reply `"The subagent is still running. I will reply with the path when it finishes."`. The `subagent_update` above shows the worktree. The worktree stays on this Mac: `git -C "$PROJ" worktree list` gives `~/.worktrunk/worktrees/proj.agent-a994d610b2942532d  73de9e1 [agent-a994d610b2942532d]`. The WorktreeCreate hook is in `~/.claude-personal/plugins/cache/worktrunk/worktrunk/a6c26c787e7e/hooks/hooks.json`.

### E15. Fresh context

```sh
bun spikes/rex-tab.ts --session "$S" --name claude-clear --cwd "$PROJ" --out runs/tab-claude-clear.jsonl --settle 8 --max 120 --type /clear --type '<ask>' -- claude --model sonnet '<remember>'
bun spikes/rex-tab.ts --session "$S" --name codex-clear --cwd "$PROJ" --out runs/tab-codex-clear.jsonl --settle 8 --max 120 --type /clear --type '<ask>' -- codex -C "$PROJ" '<remember>'
bun spikes/rex-tab.ts --session "$S" --name flywheel-clear --cwd "$PROJ" --out runs/tab-flywheel-clear.jsonl --settle 8 --max 120 --type '<remember>' --type /clear --type '<ask>' -- flywheel
bun spikes/rex-tab.ts --session "$S" --name new-codex --cwd "$PROJ" --out runs/tab-new-codex.jsonl --settle 8 --max 120 -- codex -C "$PROJ" '<ask>'
bun spikes/rex-tab.ts --session "$S" --name new-flywheel --cwd "$PROJ" --out runs/tab-new-flywheel.jsonl --settle 8 --max 120 --type '<ask>' -- flywheel
```

`<remember>` is "Remember the code word PELICAN. Reply with the word ok and nothing else." `<ask>` is "What is the code word? If you do not know it, reply with the word unknown and nothing else." The new Claude tab is the `--session-id` run of E6. The last answers:

```text
Claude after /clear: ⏺ unknown
Codex after /clear: • unknown
Flywheel after /clear: • unknown
Codex in a new tab: • unknown
Flywheel in a new tab: • unknown
```

The OSC 7577 command of the Claude tab was `claude --resume 0c2d962e-19b3-4af2-abf4-c5617c922103 --model sonnet` before `/clear` and `claude --resume 3c295672-561e-497c-9857-a049f8d511ae --model sonnet` after it. The Flywheel footer said `ctrl+s 3 sessions` before `/clear` and `ctrl+s 4 sessions` after the next turn. The times come from the event stream. Each time is the first `idle` record minus the `rex window new` call: 2771 − 598 ms for Claude, and 3711 − 916 ms for Codex.

## Proposed contract

```ts
// Values that a harness owns. The core stores them and never reads inside them.
type SessionId = string & { readonly __brand: "SessionId" }; // Flywheel chat ID, Claude session UUID, Codex thread ID
type RexBlockId = string & { readonly __brand: "RexBlockId" };
// Values that the config parser makes.
type AbsolutePath = string & { readonly __brand: "AbsolutePath" };
type SkillName = string & { readonly __brand: "SkillName" };
type Command = string & { readonly __brand: "Command" }; // the command of the harness, as the user wrote it

type Agent = { readonly session: SessionId; readonly block: RexBlockId; readonly folder: AbsolutePath };

// How Lander runs a harness: the command that the user wrote, in a folder of a Repo.
type Launch = { readonly command: Command; readonly folder: AbsolutePath };

type StartRequest = Launch & { readonly prompt: string; readonly skill?: SkillName };

type Status =
  | { readonly kind: "working" }
  | { readonly kind: "idle" }
  | { readonly kind: "needs_user"; readonly reason: "permission" | "question" | "auth" };

type SubagentSupport =
  | { readonly subagents: false }
  | { readonly subagents: true; readonly worktrees: "per_subagent" | "on_request" };

interface HarnessAdapter {
  // Runs the command in a new Rex tab in the folder, sends the first prompt, and returns when the harness has a session ID.
  start(request: StartRequest): Promise<Agent>;
  // Runs the command in a new Rex tab on an earlier session, with its history.
  resume(session: SessionId, launch: Launch): Promise<Agent>;
  // Gives one fact to the session. It works while the session is working or idle.
  deliver(agent: Agent, fact: string): Promise<void>;
  // Yields each change of status. It ends when the program of the tab exits (Rex child_exited).
  status(agent: Agent): AsyncIterable<Status>;
  // Runs the command of the chat harness, which the user made read-only, to answer one question with no tab.
  ask(launch: Launch, question: string): Promise<string>;
  // A fixed fact about the harness.
  subagents(): SubagentSupport;
}
```

How each adapter does each operation, from the runs. Each adapter runs the command of the user as written. It adds only what the contract needs, for example the first prompt or a session ID, and no permission flag:

| Operation | Flywheel | Claude | Codex |
|---|---|---|---|
| start | Tab with the command, for example `flywheel`. Chat ID from `chat.tree.created`. First prompt over ACP `session/load` and `session/prompt`. | Tab with the command and `--session-id <new uuid> '<prompt>'`. | Tab with the command and `-C <folder> '<prompt>'`. Thread ID from ACP `session/list` for the folder. |
| resume | See the fallbacks. | Tab with the command and `--resume <id>`. | Tab with the command and `resume <id>`. |
| deliver | ACP `session/prompt` from a new `flywheel --headless` process, which stays until `end_turn`. | `com.superlogical.terminal.write` | `codex queue --thread <id> --message <fact>` |
| status | `chat.turn.started`, `chat.turn.stopped`, and `agent_input.requested` facts from `flywheel events search` | OSC 7501, from `program_status_changed` | OSC 7501, from `program_status_changed` |
| ask | The chat command and `--headless --task <question> --jsonl` | The chat command and `-p --no-session-persistence --output-format json <question>` | The chat command and `exec --ephemeral --json <question>`, with stdin closed |
| subagents | `{ subagents: true, worktrees: "on_request" }` | `{ subagents: true, worktrees: "per_subagent" }` | `{ subagents: true, worktrees: "on_request" }` |

The OSC 7501 states map to `Status` as follows. The states `idle` and `done` map to idle. The state `working` maps to working. The state `blocked` maps to needs_user with the `kind` of the record. The runs gave the `blocked` kind `permission` for Claude and Codex, and an `agent_input.requested` question for Flywheel.

Each point where one harness needs a fallback:

| Point | Harness | Fallback | Run |
|---|---|---|---|
| status | Flywheel | Flywheel sends no OSC 7501. The adapter polls the typed facts of `flywheel events search --session <id> --json`: `chat.turn.started` is working, `chat.turn.stopped` is idle, and `agent_input.requested` is needs_user with reason question. ACP updates do not mark the end of a turn that the TUI started. | E10, E12 |
| resume | Flywheel | The TUI cannot open a chat by ID: `Unknown option: --resume`. ACP `session/resume` and `session/load` restore the chat with no tab. A resume in a tab needs a Flywheel flag, or the user picks the chat with ctrl+s in the TUI. The user must choose one. | E4, E8 |
| resume after a Rex restart | Flywheel, Codex | Neither sends OSC 7577, so Rex cannot bring them back. The board shows lost contact, and the user resumes with the stored ID. | E5 |
| resume after a Rex restart | Claude | The OSC 7577 record comes from the SessionStart hook of Rex, which `rex skill setup` installs. The adapter does not depend on the record, because it sets the ID with `--session-id`. | E5, E6 |
| start, session ID | Codex | Codex has no flag that sets the thread ID. After the first prompt, ACP `session/list` with the `cwd` of the folder gives the thread. An ACP thread with no turn cannot open in the TUI: `ERROR: No saved session found with ID 01a26061-8d44-7460-a6b2-ba8c56f2d77c.` | E9 |
| start, skill | all | The adapter puts the skill in the first prompt: `/<skill>` for Claude, `$<skill>` for Codex, and "Run the <skill> skill." for Flywheel. | E6, E14 |
| start, new folder | Claude, Codex | A folder that the harness does not trust opens a trust dialog. Status is needs_user with reason permission. In Claude, the default choice is `❯ No, exit`, so Enter exits Claude. The adapter types nothing into the dialog. The user answers in the tab. | E5 |
| deliver | Claude | ACP forks the session, so the adapter types into the tab with `com.superlogical.terminal.write`. Text typed while Claude works goes into the turn that runs: both prompts showed in one turn, and Claude replied `⏺ two`. | E10, E11 |
| deliver while working | Flywheel | A second `session/prompt` on the same ACP connection gave `{"code":-32600,"message":"A prompt is already running in this session"}`. A prompt from a second process went into the turn that ran. Both clients got `two` and `end_turn`. | E11 |
| ask, read-only | all | The user makes the chat command read-only, and the adapter runs it as written. For Flywheel, the user adds `--disable-tool` for `write`, `edit`, `bash`, and `code`. `--disable-tool process` gave `Headless task error: Unknown active first-party tool: process`, so the `mcp__runtime__process` tool stays in the run. | E13 |
| ask | Codex | `codex exec` printed `Reading additional input from stdin...`, so the adapter closes stdin. | E13 |
| subagents | Flywheel, Codex | Subagents share the folder by default, and a subagent gets a git worktree when the agent asks for one. Lander states no rule about subagents and their folders, so the harness decides. Lander adds no code for it. | E14 |
| environment | Claude | The adapter starts each program with the environment of a Rex tab. Another `CLAUDE_CONFIG_DIR` or Code Mode setting hides the session. | E9, E10 |
