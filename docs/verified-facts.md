# Verified facts about `agy` and OpenCode

What was checked by running the real binaries, with the version and date of each check. Recheck a fact before
relying on it after an upgrade; the `aisdk` hooks are not in OpenCode's public plugin docs. How to check without
spending quota: `pnpm smoke` for `agy`, and the built plugin in `opencode run --standalone`
against `tests/fixtures/fake-agy.ts` for OpenCode (see "Testing against OpenCode" below). A check with the real model
costs about 20k tokens of `gemini-4-neon` per turn.

## `agy acp`

### Protocol, sessions and models

- Checked 2026-12-30 with `agy acp` 1.6.6 and `@agentclientprotocol/sdk` 2.16.1: `pnpm smoke` returned ACP v1
  and the Gemini catalog. The SDK now supports `session/options` to preview configuration without opening a
  session. The raw `initialize` response lacked `agentCapabilities.sessionCapabilities.options`, so discovery
  still needs `session/new`.
- Checked 2026-12-30 on Linux with `agy acp` 1.6.6. `pnpm smoke` and a separate `initialize` check confirmed
  ACP v1, `fork`, `systemPrompt.append`, `autoReview` and `turnUsage`. The server advertised neither session
  `title` nor account `quota`. With the plugin's bundled stdio bridge, `session/new` triggered `tools/list`,
  `session/resume` returned `model`, `thought_level` and `mode`, and `session/close` succeeded. This check
  sent no prompt and ran no tool.
- In that check, `readCatalog` found six Gemini models on this account. Neon, Helium and Hydrogen offered
  `low`, `medium`, `high`, `xhigh`; Carbon stopped at `high`. Neither Orchestrator offered a level.
  `parseAgyUsage` read two groups and all four buckets from `agy usage --json`, each with `remaining_fraction`.
  The `model.quota_bucket` field [introduced for status line and terminal title scripts](https://github.com/google-antigravity/antigravity-cli/blob/2ed63548a25f7dccbb18892f7d706f0979e116de/CHANGELOG.md#L67)
  was absent from both `session/new` and `agy usage --json`.
- Checked 2026-12-17 with `agy acp` 1.6.0 and `@agentclientprotocol/sdk` 2.15.0. `session/new` and
  `session/resume` (resuming the open session after switching to Carbon) both returned 19 entries in
  `models.availableModels`. The stable ACP v1 types omit `models`; the SDK preserved it. The `model` selector
  lists base IDs. Matching each base ID plus `-<level>` against `availableModels[].modelId` agreed with
  `session/set_config_option` for all five Gemini models on this account. Neon and Hydrogen offered `low`,
  `medium`, `high`, `xhigh`; Carbon omitted `xhigh` and rejected it with `-32602`. Both Orchestrators had
  bare model IDs and no `thought_level` selector. A session's `thought_level` options describe only its
  selected model. `pnpm smoke` reports the derived levels alongside the raw selectors.
- In the same check `initialize` advertised ACP v1, `fork`, `systemPrompt.append`, `autoReview` and `turnUsage`,
  with no session `title` or account `quota` capability. `agy usage --json` returned two groups and four buckets,
  all read by the plugin. With the updated runtime, configuring Carbon with a stale `xhigh` or Orchestrator with
  `high` completed without a rejection; switching back to Neon accepted `xhigh` and `high`. No model prompt was
  sent. The tests for forks after pre-turn configuration changes use
  the local fixture; they check that the plugin uses the reported `messageId` even when step numbers shift.
- Checked 2026-12-16 with `agy acp` 1.5.32: `session/set_config_option` returned the selected model and
  `thought_level` together. Neon and Hydrogen both kept `high` in this check. A change to `low` on a model switch
  is a regression test scenario, not an observed default for those two models.
- ACP protocol version 1; `agentInfo.name` is `Antigravity ACP Server` (1.5.16, 2026-11-24).
- Capabilities: `loadSession`; sessions `resume`, `close`, `load`, `list`, `additionalDirectories`; prompts with images
  and embedded context, no audio; `_meta.antigravity.systemPrompt.append`. No MCP http/sse unless
  `--process-per-session` (1.5.16). 1.5.25 adds `autoReview` to `agentCapabilities._meta.antigravity`. 1.5.27
  (2026-12-09) advertises `promptCapabilities.audio`, `sessionCapabilities.fork` and `mcpCapabilities.http`. 1.5.28
  (2026-12-10) answers `initialize` the same, plus `agentCapabilities.auth.logout` (not checked on 1.5.27), and offers
  the same models.
- Checked 2026-12-12 against `agy acp` 1.5.30 with `@agentclientprotocol/sdk` 2.15.0. The raw ACP v1 `initialize`
  reply and the decoded reply both list `resume`, `close`, `load`, `list`, `additionalDirectories` and `fork` under
  `sessionCapabilities`. The SDK now exposes `session/set_title` in stable v1, but `agy` does not advertise `title`.
  Keep receiving titles from `agy` rather than sending edits back. The raw reply also lacks `agentCapabilities.quota`.
  Comparing the published 2.13.2 and 2.15.0 schemas, v1 elicitation is unchanged. The new `session/rewind` is
  unstable and needs a cursor that permits rewind; `sessionCapabilities.fork` alone does not establish that.
- `session/new` returns config options `model`, `thought_level` (`low`, `medium`, `high`, `xhigh`) and `mode`
  (`default`, `accept-edits`, `auto`, `plan`) (1.5.16). Models offered to this client in 1.5.20, 1.5.25 and 1.5.27:
  `gemini-4-neon`, `gemini-4-carbon`, `gemini-4-hydrogen`, three `gemini-pro-orchestrator*`, `claude-opus-5-5` and
  `claude-sonnet-5-5` (GPT-OSS, offered in 1.5.16, is gone). 1.3.0 offered Claude only to clients whose
  `clientInfo.name` was on an allowlist (Zed, Xcode, JetBrains; antigravity-cli issue #1318).
- `session/new` also returns the plan in `_meta.antigravity.tier` (`{ name, id, upgradeUri }`), and each session sends
  `usage_update` with `used` and the context window `size` (1,048,576). This update does not report remaining quota.
- `agy usage --json` (1.5.27, 2026-12-09) reports the account quota without opening a conversation or spending any:
  `command.data.groups[]` (`Gemini Models`, `Claude and GPT models`), each with `buckets[]` of `id` (`gemini-weekly`,
  `gemini-5h`, `3p-weekly`, `3p-5h`), `window` (`weekly`, `5h`), `remaining_fraction` (0 to 1) and `reset_time` (ISO;
  missing while the bucket is unused); `response` holds the same as tab-separated text. Same shape in 1.5.28
  (2026-12-10); its changelog says it now leaves `remaining_fraction` out when it does not know the share, where it
  used to send 0 (not seen: every bucket had one).
- `agy login --status` (1.5.28) prints the signed-in account and exits 0, or exits 1 when signed out (from the
  changelog; only the signed-in case was run).
- Sessions persist on disk: a new `agy` process lists them (`session/list` by `cwd`) and reopens them with
  `session/resume`.
- A session the process does not have open (1.5.29, 2026-12-11): `session/prompt`, `session/set_config_option` and
  `session/fork` fail with `-32002` `Session not found: <id>`; `session/resume` of an ID it never saved fails with
  `-32603` (`Failed to read session <id>; retry, or load it with session/load`); `session/close` of one succeeds. A
  session resumed again while open stays one session: a single `session/close` closes it, and the next call fails with
  `-32002`. Another `agy` process that resumed it keeps its own copy open. An open session left unused for 12 minutes
  stayed open.

### Turns, usage and compaction

- Checked 2026-12-30 with `agy acp` 1.6.6 after [1.6.5 changed how ACP handles failed response steps](https://github.com/google-antigravity/antigravity-cli/blob/2ed63548a25f7dccbb18892f7d706f0979e116de/CHANGELOG.md#L115).
  `session/load` replayed all five historical standalone warnings checked, including one quota warning, as
  individual `agent_message_chunk` updates with `\n⚠ …\n`. None was the exact 404 below. This verifies replay
  only; the live 404 diagnostic that triggers `autoRetry` remains unverified on 1.6.6.
- Checked 2026-12-29 with `agy acp` 1.6.5 (`gemini-helium` `low`/`medium`, `gemini-4-neon` `medium`/`xhigh`): when a
  `run_command` backgrounds after `WaitMsBeforeAsync` and the model streams an interim message before waiting for it to
  finish, `agy` emits `usage_update` (carrying `_meta.antigravity.turnUsage`) once right after every completed internal
  model step — never between chunks of the same thought or message step — while the background `run_command` stays
  `in_progress` until it exits and settles via `tool_call_update`. Closing the open `text`/`reasoning` block on
  `usage_update` emits `text-end`/`reasoning-end` immediately so OpenCode persists the text and emits
  `session.text.ended` while the background command is still running instead of leaving the text block open until the
  next step.
- Checked 2026-12-22 with `agy acp` 1.6.2 (`gemini-helium`, `thought_level` `low`). Neither `initialize` nor
  `available_commands_update` advertised a way to retry a finished turn. [ACP v1](https://agentclientprotocol.com/protocol/v1/session-setup#resuming-sessions)
  describes `session/resume` as restoring the session. After `end_turn`, sending `continue` through `session/prompt`
  added a user message: `session/load` replayed the original prompt, the answer (`step-1`), `continue` and a second
  answer (`step-3`).
- In that check, asking Helium to quote `⚠ NOT_FOUND (code 404): Requested entity was not found.` produced exactly
  that text (no surrounding newlines) in one `agent_message_chunk` with `messageId: "step-1"`, followed by `end_turn`.
- Reported 2026-12-23 from `agy acp` 1.6.2 logs (`acp-server-.log`) and OpenCode DB across 5 hits: `agy acp` emits
  terminal backend errors as a single `agent_message_chunk` formatted as `\n⚠ %s\n` (bare `U+26A0`, no `U+FE0F`,
  leading and trailing `\n`) with a fresh `messageId` (`step-<N>`) right before `stopReason: "end_turn"`. Observed
  standalone (after a tool call or at turn start) and mid-turn after prior text on an earlier `step-<N>`. Not every
  body uses `STATUS (code NNN): …`: observed both `\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n` and
  a quota hit `\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 45m30s.\n`.
- In two more Helium sessions, `session/cancel` after a completed file read ended the turn `cancelled` before any
  answer text. Sending `continue` returned the value without another tool call. In the second test, we closed the
  session, forked it, changed the file and resumed both branches. `continue` on the original and the original prompt
  on the fork both returned the **old** value. `session/load` showed one completed read and two user messages in
  each branch. These observations cover cancellation only; they give no guarantee against repeated tool calls.
- Checked 2026-12-21 with `agy acp` 1.6.1 (`gemini-4-neon`, `thought_level` `low`): `agy`'s native `invoke_subagent`
  (`TypeName: "research"`) emitted `tool_call` (`status: "in_progress"`, `kind: "other"`, `rawInput: { Prompt, Role,
  TypeName }`) and 60 ms later `tool_call_update` (`status: "completed"`, no `content` or `rawOutput`) as soon as the
  subagent launched. `session/prompt` stayed open (~8 s) until the subagent finished and woke the parent, which then
  streamed the final answer and ended `end_turn`. No child progress, child tool calls, subagent conversation ID or
  permission requests were emitted over ACP while the subagent ran.
- On 2026-12-16 `agy acp` 1.5.32 advertised `usage` in `available_commands_update`. On a fresh session `/usage`
  returned `agent_message_chunk` text with `### Session`, `- Context: 0 / 1048576 tokens (0%)` and
  `- Total tokens: 0`, followed by `### Quota`, then `end_turn`. Nonzero counts are tested with the fixture.
- `session/prompt` answers with `usage` (unstable in ACP, missing from the SDK's stable types): per-turn counts where
  `inputTokens` excludes `cachedReadTokens`, `outputTokens` includes `thoughtTokens`, and on a single-step turn
  `totalTokens` equals the turn's last `usage_update.used`. On multi-step turns (with tool calls), `usage` sums every
  internal model call and can exceed the context window, while `usage_update.used` tracks the actual context occupancy.
  The `usage_update` arrives before the response. Resuming a session sends none.
- `agy` compacts a session on its own near a server-chosen threshold (reported around 256k tokens on 1M models);
  `AGY_CLI_AUTO_COMPACT_OVERRIDE` (`700000`, `800K`, `80%`) changes it. A leading `/compact` prompt over ACP runs the
  compaction: the turn ends `end_turn` with no text.
- A prompt whose text starts with one of the commands `agy` announces (`available_commands_update`, right after
  `session/new`: its own and the user's skills) runs that command. OpenCode passes `/schedule …` and the like through
  as plain text.
- Files in the prompt: text resources and images are read; a `resource` with a `blob` (a PDF) is ignored. A
  `resource_link` to a `file://` path is read with `agy`'s `read` tool, also outside the workspace and without a
  permission request.
- 1.5.27 (2026-12-09): a PDF embedded as a `resource` with a `blob` reaches the model itself, with no tool call (it
  read a code word printed in it; about 11k input tokens on `gemini-4-hydrogen`). Media over 20 MB is refused before
  the turn with `-32602` (`media exceeds 20MB limit`), and so is an `audio` block whose `data` is not base64.
- `session/fork` (1.5.27, 2026-12-09) works on a session already closed: the new session keeps the source's history,
  its model and its `_meta.antigravity.systemPrompt.append` text. 1.5.27 forks only whole conversations.
- 1.5.28 (2026-12-10) cuts a fork after a turn (two turns on `gemini-4-neon`, `thought_level` `low`).
  `agent_message_chunk` and `agent_thought_chunk` carry `messageId`, the conversation step: a session's first answer
  is `step-1`, the second `step-3` (the user's messages are the steps in between). `session/fork` with
  `_meta: { jetbrains: { air: { fork: { messageId: 'step-1' } } } }` keeps the turns up to that one: the fork
  remembered the first turn's code word and not the second's. An unknown `messageId` (`nope`) fails with `-32602`;
  an empty one forks the whole conversation. A fork's later steps keep counting from the cut. `initialize` announces
  none of it. Unchanged in 1.5.29 (2026-12-11): same `messageId`s, same cut, same `-32602`, and the same `initialize`
  and `agy usage --json` shapes.

### Question routing (1.6.6, 2026-12-30)

- With `agy acp` (`gemini-4-neon`, `low`, form elicitation enabled), asked one native
  subagent to use `ask_question`. The parent reported `invoke_subagent` in progress and completed, then returned
  `UNAVAILABLE` and `end_turn`. Replay confirmed `TypeName: "self"`. The client received no permission request
  or form, so this run did not establish which session ID a native child's form would carry.
- In a separate local simulation on the same date, an ACP server sent `session/request_permission` followed by
  `elicitation/create` for the same `ask_question` call. On approval the plugin emitted one OpenCode `question`
  and returned the selected value on resume. Denial produced no question. With an unknown session ID the plugin
  cancelled the permission request and refused the form without asking another session.

### Questions (1.5.29, 2026-12-11)

- `agy`'s own `ask_question` tool (`tool_call` `name: 'ask_question'`, `kind: other`, `rawInput.questions[]` with
  `question`, `options` and `is_multi_select`) asks through ACP `elicitation/create` when the client advertises
  `clientCapabilities.elicitation.form: {}`. The `tool_call` arrives first (`in_progress`, then `pending`), then the
  request: `mode: 'form'`, the `sessionId`, the `toolCallId`, `message: 'The agent has a question.'` (`… has 2
  questions.`) and one field per question: `q<n>` a `string` with `oneOf: [{ const: '1', title: 'A' }, …]`, or for a
  multi-select an `array` with `items.anyOf` of the same; and `q<n>_other`, a free-text `string` ("Optional free-form
  answer to: …"). The answer's values reach the model as titles, a field and its `_other` joined (`A, B`).
- An `accept` sent after 205 s ended the call `completed` and the turn went on, beyond the MCP tool deadline.
- `decline` reaches the model as `User Skipped` for every question. A JSON-RPC error makes `agy` ask in the chat
  instead, as without the capability: the turn ends `end_turn` with the questions as text (`Pick a letter\n- [1] A\n-
  [2] B`), and `ask_question`'s `tool_call` never settles.

### MCP elicitation in ACP sessions

Checked 2026-12-12 with `agy acp` 1.5.30, ACP v1, `gemini-4-neon`, a fresh session per check and an `opencode`
stdio server passed in `session/new`. The server's single tool asked for a synthetic A/B choice and then a URL
interaction (`https://example.invalid/`, never opened) via MCP `elicitation/create` during the same `tools/call`.

- `agy` negotiated MCP `2025-11-25`, advertising `roots` and `elicitation: { form: {}, url: {} }`. With either
  `form` alone or both `form` and `url` advertised by the ACP client, it answered both MCP requests with `cancel`
  within milliseconds. Neither produced an ACP elicitation. In the second check we inspected the incoming ACP
  messages before SDK decoding; `agy`'s own `ask_question` in that same turn **did** produce `elicitation/create`
  with `q1` and `q1_other`.
- There was no open MCP elicitation to hold past 180 s. This does not establish that a pending question pauses a
  tool deadline, or how a server configured outside ACP behaves. The 1.5.28 changelog entry about unbounded
  interactive root prompts does not establish forwarding over ACP.
- `node scripts/agy/smoke/smoke.ts` reported `oauth-personal`, `gemini-api-key` and `agent-platform` as authentication
  methods. No sign-in or account change was attempted. This does not establish URL or request-scoped elicitation
  during authentication.

In a separate turn with the same CLI and model, we appended the plugin's `TOOLS_RULES` and offered a stand-in
`render` tool. Asked in Spanish to show two button previews and wait for a choice, without naming a tool, `agy`
completed two render calls with `awaitAnswer: false`, then asked one two-option question via ACP. The adapter sent
`accept` for a simulated selection after 185 s. `ask_question` completed and the turn ended with `end_turn`.
No MCP call was waiting during those 185 s. This checks tool selection and the ACP wait, not the editor's UI.

### The process

- Closing `agy acp` leaves no child process behind (checked with an open session and after turns).
- Each `agy` process listens on two loopback ports of its own (one HTTPS, one HTTP) and starts the MCP servers of the
  user's Antigravity configuration as children; that is the weight of each process, not the plugin.

## MCP servers in `agy` (1.5.20, 2026-12-01, unless noted)

Checked with a dependency-free stdio MCP server whose one tool answers after a set delay, one turn per check, model
`gemini-4-neon`.

- A stdio server in `session/new` `mcpServers` is started per session (`initialize`, `tools/list`) and gets `SIGTERM`
  on `session/close`. The model sees each tool directly as `mcp_<server>_<tool>`. Since 1.5.26 it does not (checked
  with 1.5.27, 2026-12-09): it sees only `call_mcp_tool`, not the tool's name or description, unless the tool in
  `tools/list` carries `_meta["antigravity/alwaysLoad"]: true`, which shows it as before.
- When multiple sessions in the same `agy acp` process register a stdio MCP server with the same `name` (`opencode`)
  and different arguments (`--session`), `agy` disambiguates subsequent servers as `<name>_<8 lowercase hex>` (for
  example `opencode_b4823f84`), exposing their tools to the model and in ACP `tool_call` / `session/request_permission`
  as `mcp_opencode_<8-hex>_<tool>` (1.5.27–1.5.28, 2026-12-10).
- Before each `tools/call`, `agy` sends `session/request_permission` (`allow` / `deny`) for the call, and reports it as
  a `tool_call` (`kind: other`) whose `rawInput` adds a `toolSummary` that the MCP arguments do not carry.
- Each `tools/call` carries `_meta` with `antigravity.google/conversation_id` (the ACP session ID),
  `antigravity.google/root_conversation_id`, `antigravity.google/artifacts_dir` and a `progressToken`.
- Every MCP tool call is cut after **3 minutes**: the call fails with `MCP tool call to server "<name>" timed out after
  3m0s: context deadline exceeded`, the server gets `notifications/cancelled` (`requestId`), and the turn goes on
  (`end_turn`, the model reports the error). `notifications/progress` every 30 s does not reset it, and `agy` does not
  relay progress over ACP. `_meta.timeoutSeconds` on an ACP `mcpServers` entry is ignored, and so is an entry of the
  same name in `mcp_config.json` that holds only `timeoutSeconds` (no `command`): the ACP server still stops at 3
  minutes.
- Still so with 1.5.30 (2026-12-14, one turn, `gemini-4-neon-high`, a 200 s tool): `notifications/cancelled`
  (`reason: "context deadline exceeded"`) came 180.0 s after `tools/call`, the ACP `tool_call_update` went `failed`
  with the same `timed out after 3m0s` text, and the turn ended `end_turn`. `_meta.timeoutSeconds: -1` and
  `_meta.antigravity.{timeoutSeconds,mcpTimeoutSeconds}: -1` on the `mcpServers` entry changed nothing; `agy acp
  --help` lists no timeout flag, and the binary's strings name no ACP-side key for it.
- `session/cancel` during a call ends the turn `cancelled`, marks the call `failed` and sends the server
  `notifications/cancelled` (`reason: "context canceled"`) at once.
- A `run_command` with `IsDaemon: true` (and `WaitMsBeforeAsync`) stays `in_progress` over ACP while `agy` goes on
  with other tools; it settled only when the turn was cancelled 233 s later (`failed`, "Command was terminated by
  signal or canceled"). Seen 2026-12-14 in an OpenCode session record on OpenChamber, `gemini-4-neon`, with a plugin
  build from before `PARK_WAIT`: a bridged `execute` called 53 s after the daemon started waited until `agy` cut it
  at 180 s.
- Servers in the user's `~/.gemini/config/mcp_config.json` (`{ "mcpServers": { "<name>": { "command", "args", "env",
  "timeoutSeconds" } } }`) start in **every** `agy` process. `timeoutSeconds` bounds their tool calls (`10` cut a 30 s
  call at 10 s), and `-1` removes the bound (a 240 s call completed). Unless marked `tools.eager`, the model reaches
  them through the generic `call_mcp_tool` (`ServerName`, `ToolName`, `Arguments`, `kind: execute`). Only the user
  edits that file: the plugin must not write it.

### What reaches the model

- The model never sees a server's `instructions` (checked 2026-12-03 in the `initialize` result and in the
  `server/discover` result).
- `session/new` `_meta.antigravity.systemPrompt.append` (`agentCapabilities._meta.antigravity.systemPrompt.append` is
  `true`) reaches the model at the end of its system prompt, after `</user_information>`. The session keeps it: a new
  `agy` process that resumes the session (`session/resume` without `_meta`) still shows it to the model. Sending it
  again in `session/resume` `_meta` **adds** to it (the model saw both texts), so send it only in `session/new`.
- No length limit showed up for either channel (1.5.25, 2026-12-05, one turn): an append of 19,982 characters and an
  MCP tool description of 7,966 characters reached the model whole (it reported code words placed at the start, the
  middle and the end of each; 18,770 input tokens for the turn). `CATALOG_LIMIT` is the plugin's own budget.
- The mixed mode end to end (1.5.25 with the built plugin in OpenCode 2.4.5, 2026-12-05, one turn): asked without
  hints, the model listed the 11 Code Mode groups exactly as `execute`'s description names them, said to find unlisted
  tools with `await search("<words>")`, and called `tools.opencode.worktree_list({})` through `mcp_opencode_execute`
  with the right path (the result came back).

## OpenCode (2.4.1 on 2026-11-24, unless noted)

- OpenCode 2.5.1 source (2026-12-16): `session.revert.committed` carries `sessionID` and `to`. The projector
  removes the message at `to` and all later messages. A replacement prompt can already follow the retained turn.
- OpenChamber v2.10.2 source (2026-12-16), `packages/ui/src/sync/model-attachment-paths.ts`: declared audio and
  video take the `file-and-path` route. The file is kept alongside a text note. This is a source check, not a live
  end-to-end playback test.

### The provider and `doStream`

- A provider whose `package` starts with `aisdk:` goes through the AI SDK route. OpenCode runs the `aisdk` `sdk`
  hooks and fails with "No AISDK provider plugin returned an SDK" when none sets `input.sdk`; then the `language`
  hooks, using `input.language ?? sdk.languageModel(id)`. Nothing is installed for the package name. Still so in 2.4.5.
- `doStream` receives the headers set in the `model.request` hook, OpenCode's own `x-opencode-session-id`, and the
  `context` hook's extra `options` under `providerOptions[providerID]`.
- Tool calls with `providerExecuted: true`, followed by their `tool-result`, show as completed tools.
- A `tool-call` part without `providerExecuted`, then `finish` with `tool-calls`, makes OpenCode run the tool and call
  `doStream` again with the prompt ending `assistant[tool-call] | tool[tool-result]` (2.4.3; `execute` with
  `return 1 + 1` brought `2` back to `agy`, and `return 40 + 2` brought `42` in 2.4.5). A tool that fails (invalid
  arguments) comes back as `text` holding `{"error":{"type":"tool.execution","message":…},"content":[]}`.
  `options.tools` holds the tools as `{ type: 'function', name, description, inputSchema }`; standalone offers edit,
  glob, grep, question, read, shell, skill, subagent, webfetch, websearch, write and execute.
- With no variant chosen, `event.model.variant` is `default`: pass only `agy`'s own thinking levels.
- A message's recorded input is the `finish` usage's `inputTokens.noCache`, not `total`; its output is
  `outputTokens.total` minus `reasoning`. With `noCache` missing the session shows 0 tokens and 0% context.
- OpenCode retries a request whose `doStream` throws a plain `Error` (11 attempts seen). The `retry` session hook
  decides: `event.decision = { retry: false }`.
- OpenCode drops attachments whose kind (`pdf`, `audio`, `video`, `image`) is missing from the model's
  `capabilities.input` ("this model does not support pdf input"); other files pass.
- OpenCode 2.5.0 (2026-12-09) also drops audio and video for a model whose `api.name` is not `generate-content` or
  `interactions`, whatever `capabilities.input` says. Models from the `aisdk` hooks have `api.name` `ai-sdk`, so
  `antigravity` models never get them: `opencode run -f beeps.wav` and `-f clip.mp4` reached the model as
  `ERROR: Cannot read "<name>" (this model does not support audio input). Inform the user.` A PDF passes.
  OpenChamber (2.9) sends audio and video as a note with the saved file's path for every model, for the same reason.
- The refusal reaches `doStream` as a text part of its own, and OpenCode still stores the file inline with the user
  message: `ctx.session.context` returns it in the user message's `files` (`data` in base64, `mime`, `name`,
  `source.type` `inline`). Sending it to `agy` in place of the refusal worked end to end with `opencode run
  --standalone` (2026-12-09, `gemini-4-neon`): a WAV was heard (it counted 6 of 5 beeps, as it did straight over ACP)
  and an MP4 was read (its code word and what moved, with no tool call).
- A file attached by path (`@/path/clip.mp4`, `source.type` `uri`) is stored with its bytes too: OpenCode reads the
  `file://` path when the message is sent and keeps the base64 in `data` (`Prompt.FileAttachment.data` is always
  base64). Verified 2026-12-09 with OpenChamber's dev web build on the bundled OpenCode 2.4.6: a 14.3 MB MP4 sent
  through `@` reached `gemini-4-neon` in place of the refusal and it read the code word on screen.
- `opencode run` without `--standalone` talks to the background `opencode serve --service`, which keeps the plugin
  file it first imported until it restarts: test a new build with `--standalone`.
- Models registered after setup (`ctx.provider.reload()`) may come too late for a request made right at start:
  setup waits for the first discovery when no catalog is saved. With a saved catalog setup starts nothing.

### Session hooks

- Checked 2026-12-30 with OpenCode 2.7.0 `run --standalone`, `fake-agy` and a separate plugin adding three
  messages in a global `experimental.step` hook. In `context`, all three and the typed prompt had `role: "user"`.
  `session.context()` returned the same IDs, with types `synthetic` for the three additions and `user` for
  the prompt. Plugin 0.20.0 sent the unmarked and custom-source additions to ACP and filtered the automation.
  With the ID check, only the typed prompt reached ACP. In a second run the hook added the same three messages
  again while a bridged `skill` call was parked. The turn resumed with the skill's result. OpenCode
  [records step context before inbox delivery and again after compaction](https://github.com/anomalyco/opencode/blob/v2.7.0/packages/core/src/session/runner/llm.ts#L232-L348).
- The `title` and `compaction` hooks skip the model call when they set `result`; `model.request` still runs for them
  (with `kind` `title` or `compaction`), so it must not reject those kinds. `event.messages` in the `title` hook holds
  OpenCode's title prompt, not the conversation: read `ctx.session.context` for the user's first message.
- The `compaction` hook does not say why it runs. `session.compaction.started` (`reason` `manual` or `auto`) is
  published just before the hook, but reaches a plugin's `ctx.event.subscribe` a few milliseconds after the hook
  starts: wait for it in the hook. `opencode api session.compact --param sessionID=… -d '{}'` starts a manual one.
- After a compaction, the next request starts with a user message holding the summary in
  `<conversation-checkpoint>…</conversation-checkpoint>`.
- Observed 2026-12-29 in an OpenCode 2.6.7 session DB (`session_message` / `session_part`), `agy acp` 1.6.5 logs, and
  verified end to end with OpenCode 2.7.0 (`serve` + `fake-agy.ts`):
  when a manual compaction (`reason: "manual"`) runs between a parked `tool-calls` step (`finish: "tool-calls"`,
  bridged `execute` completed) and the resuming step, `compaction` closes the parked turn and runs `/compact` in `agy`,
  after which OpenCode's `SessionRunner.drain` still starts one follow-up `doStream` step carrying only
  `<conversation-checkpoint>…</conversation-checkpoint>` (without the pre-compaction `tool-result` or new user input).
  Returning an empty `finish: "stop"` stream for that step causes OpenCode 2.7.0 to inject a `synthetic` retry message
  (`Your previous response had no visible output. Continue and produce a visible response.`) and start another model
  call; returning a short local text notice with `finish: "stop"` goes straight to `idle` (`succeeded`) without calling
  `agy`. When manual compaction runs while idle, OpenCode goes straight to `idle` (`succeeded`) without calling
  `doStream`. OpenCode also triggers `auto` compactions between a `tool-calls` step and the resuming step, folding the
  settled tool results into `<conversation-checkpoint>` as well, and emits `session.step.started` (with
  `model.providerID`) when dispatching the follow-up step before `doStream` runs.
- A compaction that starts on a new user message keeps that message (`metadata.keepID`) only as text in the
  checkpoint's `<recent-context>` (`[User]: o?`): history is read from the compaction on, and the kept messages
  come before it. So the request after it holds no user message of its own. Seen 2026-12-14 in an OpenCode session
  record (an `auto` compaction whose `keepID` was the user's `o?`, then the plugin's "no new user input" error), and
  in OpenCode's source (`SessionHistory.withRecentText`, `toLLMMessage` for `compaction`, at commit `01367019e2`).
  At the `compaction` hook, `ctx.session.context` still holds that message: only a `completed` compaction bounds the
  history it reads (`latestCompaction`), and the one running the hook is not yet (source only, not checked against a
  live server).
- OpenCode reports a successful stream whose `finish` maps to `unknown` (the plugin sent `other` for `cancelled`) as
  `provider.invalid-output` "The provider response ended with an unknown finish reason." (`session/runner/step.ts`,
  same commit; seen in that record).
- A `context` hook scoped to `{ providerID: 'antigravity' }` removes tools from `event.tools` before they reach
  `doStream`, for that provider only (2.4.3, 2026-12-03; still so in 2.4.5). It does not reach Code Mode.
- Checked 2026-12-27 with OpenCode 2.6.7 (`run --standalone`): when an instruction file (`AGENTS.md`), skill list,
  catalog, date or dynamic context changes mid-session (including while a turn is parked on a tool), OpenCode stores a
  `system` message (`metadata.notice: "instructions"`). In `SessionHooks['context']` it appears in `event.messages`
  with `role: "system"`; OpenCode's AI SDK adapter converts any surviving `role: "system"` message into a
  `role: "user"` message wrapped in `<system-update>\n…\n</system-update>` for `doStream`. Reading a file under a
  subdirectory with its own `AGENTS.md` emits a `synthetic` message that appears in `context` with `role: "user"` and
  `metadata: { instruction: { paths: […] } }` (and as plain `role: "user"` text without metadata in `doStream`).
  Filtering `event.messages` in a `context` hook scoped to `{ providerID: 'antigravity' }` removes both before
  `doStream` without altering stored session history.
- Source check (2026-12-28): OpenCode sends automation prompts as `synthetic` messages.
  [2.5.1](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/automation.ts#L606-L613) sets
  `metadata.automation.id`; [2.6.7](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/automation.ts#L728-L743)
  also sets `metadata.source: "automation"` on runs, while pause notices carry only the automation object.
  In 2.6.7, `session/runner/to-llm-message.ts` maps `synthetic` to `role: "user"` with the same ID.
  `session/model-request.ts` exposes the stored metadata to the `context` hook on primary requests and strips
  it before the provider call. Input recovered after automatic compaction bypasses that hook, so `pendingInputOf`
  applies the same filter before joining messages.
- Permission actions are V2 names: commands are `shell` (V1's `bash`). A rule with no match means `ask`; a `deny`
  rule rejects `ctx.permission.assert` even under `opencode run --auto`.

### Tools and Code Mode

- OpenCode 2.7.0 (2026-12-29, `run --standalone` with `fake-agy`): `context.skill.list()` returned both a
  skill denied by a `skill` permission rule and a skill with `disable-model-invocation: true`. The `context` hook's
  `system` metadata (`experimental.instructions`, key `core/skill-guidance`) omitted both and listed a third,
  allowed skill. Changing `event.tools.skill.description` reached the bridge's `tools/list`. The instructions
  metadata is experimental and describes the initial guidance for the session. After denying the third skill and
  resuming with `--session`, the metadata still listed its ID. A separate `role: "system"` message announced
  the removal. A multiline skill description containing an indented `<skill>` and `<id>` appeared verbatim in
  the guidance, indistinguishable from another entry when scanning for IDs alone.
- `context.tool.list()` returns each tool as `{ id, name, description, options }`, with `options.namespace`
  (`opencode.session`) and `options.codemode` (`true` = only inside `execute`, `{ pinned: true }` = directly and inside
  `execute`). Plugins register late: 22 tools at setup, 55 after 20 s. `execute` itself is never in the list (2.4.3,
  2026-12-03).
- The Code Mode catalog is partial (2.4.5, 2026-12-05): it sits in OpenCode's system prompt with a global
  `search(...)`, and `execute`'s description says only the catalog's tools and those `search` returns are callable.
  The catalog is not in that description, so `agy` learns of Code Mode tools only from the plugin (the catalog it adds
  to `execute`'s description).

### Plugins

- Plugins run inside the OpenCode binary, on Bun (`process.execPath` is `/usr/bin/opencode`), so the tools bridge
  names `node` as its command instead of `process.execPath`. An imported plugin's `import.meta.main` is `false` (2.4.3).
- OpenCode runs `setup` once per location (project directory) in the same server process: per-instance state there
  multiplies, which is why `agy` is pooled.
- A single plugin file dropped into `~/.config/opencode/plugins/` loads with the default options (0.1.0). Plugin paths
  in a config must be directories; a file path is skipped with "configured plugin path must be a directory" (2.4.5).
- Two copies of the plugin with the same `id` (2.4.5, 2026-12-05, each copy wrapped to record its `setup`): OpenCode
  imports both ("loading plugin" for each, no duplicate warning) but runs `setup` only for the first, with that
  entry's `options`; the other never registers anything. First means: the global config
  (`~/.config/opencode/opencode.json`) and the global plugins folder (`~/.config/opencode/plugins/`) come before the
  config named by `OPENCODE_CONFIG`, which comes before both `OPENCODE_CONFIG_CONTENT` and the project's
  `opencode.json` (`OPENCODE_CONFIG_CONTENT` against the project's config was not checked). So a copy the user lists
  globally, with its options, wins over one a host hands OpenCode through `OPENCODE_CONFIG` or
  `OPENCODE_CONFIG_CONTENT`; one in the project config loses to one in `OPENCODE_CONFIG`.

### End to end with OpenCode 2.5.0 and agy 1.5.27 (2026-12-09)

- The built plugin, loaded by `opencode serve` with `"models": "all"`: `POST /api/rpc/antigravity/usage` with
  `{"input": {}}` answered the quota as `{"output": …}` (the location's plugin loads on its first use, before that
  `rpc.unavailable`). A turn on `antigravity/gemini-4-hydrogen` with a PDF attached as a `file:` URL read the PDF's
  text with no tool call and listed `mcp_opencode_question`, `mcp_opencode_skill`, `mcp_opencode_subagent` and
  `mcp_opencode_execute` as callable. `POST /api/session/{id}/fork` with `{}` (the whole session) reached the plugin as a
  `session.forked` whose cut `forksWholeConversation` took as whole, and the fork's first turn named the PDF's text
  without it.

### End to end with OpenCode 2.5.1 and agy 1.5.28 (2026-12-10)

- A `finish` part's `providerMetadata.antigravity` is kept as the assistant message's `native` (what
  `ctx.session.context` returns), and a fork copies it; a `text-end`'s or `reasoning-end`'s goes to that content
  part's `native`, and a `text-start`'s is dropped.
- `POST /api/session/{id}/fork` takes `{ "before": "<message ID>" }` (or `{}` for the whole session); `session.forked`
  then reports `boundary: { type: 'before', messageID }`. Two turns on `gemini-4-neon` (code words ALPHA, then BRAVO),
  forked before the second user message: the fork's first turn remembered only ALPHA.

### OpenCode 2.5.1 with the built plugin and a local `fake-agy` (2026-12-14)

- With `fake-agy` returning `cancelled` after a message chunk and usage, `finish` (`other`, raw `cancelled`)
  followed by `error` reported the cancellation text once. The failed assistant message in `session_message`
  kept `native.messageId` (`step-1`) and 1,000 input tokens. No retry event or compaction followed.
- With the fixture reporting 970,000 input tokens in a 1,048,576-token window, the next prompt after three seconds
  triggered a completed `auto` compaction. `metadata.keepID` was the preceding **assistant** message (a precomputed
  summary, `session/compaction.ts` at tag `v2.5.1`), and the fixture echoed the new prompt once as `step-3`.
  OpenCode prepares summaries in the background by default and can apply one without running `compaction` again.
  `session.inbox.enqueued` carries the resolved payload; `session.inbox.delivered` identifies it by `inboxID`.

### Provider-executed tools (2026-12-25)

- Replaying ten existing sessions with `agy acp` 1.6.4 (`session/load`) matched 1,188 tool IDs and names in
  OpenCode 2.6.7. All 397 `run_command` calls had `rawInput.toolSummary` and a numeric `rawOutput.exit_code`.
  32 completed commands had nonzero exits. `edit_file` supplied either `Target` and `Replacement` or an array of
  `Edits`. All 30 edits and 20 writes had ACP `diff` content. Replay shows final states, not live output timing.
- With OpenCode 2.6.7 `run --standalone --format json` and a local `fake-agy` fixture, seven calls using the
  names `shell`, `antigravity.read`, `write`, `antigravity.edit` and `todowrite` were stored once each with
  `executed: true`. The shell and write inputs would have created files if run locally; neither did.
  A `tool-result` with `{ type: "text", value }` stored the text verbatim; `{ output }` stored a JSON string.
  `{ type: "error", value }` supplied the error message. A `tool-result`'s `providerMetadata.antigravity.exit`
  reached the tool's `native.exit` and the CLI's `metadata.providerResult.state.exit`. It did not populate
  `state.metadata`.
- Splitting the fixture's read content, command `rawOutput` (exit 7) and edit `diff` from the final status updates
  produced the same seven stored tools after accounting for timestamps and temporary directories. This tests
  partial ACP updates; the order of events during a live `agy` turn remains unverified.
- OpenCode 2.6.7 TUI (`--standalone --session`): with plugin 0.17.0, clicking `read_file` showed the lines read
  and clicking `edit_file` showed the requested replacements. The built-in `read` and `edit` rows hid those
  details, even at high verbosity with grouping off. Clicking `antigravity.read` and `antigravity.edit` showed
  the lines, replacements and unified patch with both fixtures. Shell output, nonzero exits, refusals, numbered
  write previews, todos and the Antigravity quota sidebar were visible.
- OpenChamber 2.9.1 (`aa45f5e7b1`): mounting `ToolPart` in a DOM test with both sets of stored calls showed the
  command, output, refusal, write preview and task progress. `antigravity.read` and `antigravity.edit` used the
  Read File and Edit File rows with the line range, contents and unified patch. Diff statistics require
  `state.metadata.files` or a metadata patch.

### Testing against OpenCode

- On 2026-12-27, OpenCode 2.6.7 (`run --standalone --auto --format json`) with the built plugin and `fake-agy`'s
  `use-opencode:execute {"code":"return 40 + 2"}` while editing `AGENTS.md` (with an updated mtime) during the
  initial `session/prompt`: OpenCode persisted a `system` message (`metadata.notice: "instructions"`,
  `The instructions changed: Instructions from: …/AGENTS.md`) between the `tool-calls` assistant step and the next
  step; the plugin kept it out of `doStream`, resumed the parked turn, returned `tool result: 42` with `stop` and
  exited 0.
- On 2026-12-22, OpenCode 2.6.6 (`run --standalone --format json`) with the built plugin and `fake-agy`'s
  `terminal-404` kept the partial answer, emitted `step_finish` with reason `error` followed by `error` and exited 1.
  With `autoRetry: true` it displayed the continuation notice, returned `echo: continue`, finished with `stop` and
  exited 0. This checks the host's handling of a simulated ACP sequence.
- Run OpenCode under `env -i` with temporary `XDG_*` directories: inherited `OPENCODE_CONFIG` and `OPENCODE_CLIENT`
  otherwise load the parent instance's configuration and plugins. Point the config at a directory holding the built
  `dist/index.js` and a `package.json` with `exports`, and set the plugin's `command` option to a script that runs
  `tests/fixtures/fake-agy.ts`.
