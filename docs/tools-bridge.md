# Tools bridge

How OpenCode's tools reach `agy` (decided 2026-12-02; the terms-of-service rules in `AGENTS.md` bound all of it). The
code is `src/mcp/` (the wire), `src/opencode/turn-runner/` (park and resume), `src/opencode/tools/` (what is bridged
and what `agy` is told), and the wiring in `src/agy/runtime/` and `src/plugin/setup/`.

## The server

With the `tools` option on (the default), an ACP session opened by a request with bridgeable tools gets one MCP
server, `opencode`, configured only by its command line (`BRIDGE_FLAG` and `*_ARG` in
`src/mcp/bridge/bridge.types.ts`, read with `parseArgs` from `node:util`, strict, no positionals):

```text
node <bundle> --antigravity-acp-bridge --socket <path> --session <OpenCode session> --token <hex>
```

`agy` resolves `node` from `PATH`, like the plugin's own `agy`; the bridge needs nothing but Node 26.13.1 APIs and the
entry has no `env`. `src/index.ts` passes the bundle's path to `createSetup`. Arguments that do not parse, or a missing
value, leave the server answering `initialize` with no tools and failing calls, with a line on stderr. An error on its
stdout (`EPIPE` once `agy` is gone) stops it quietly.

`--socket` names a local IPC endpoint. On Unix the socket lives in a private (0700) temporary directory, removed on
disposal or process exit. On Windows Node expects a named pipe: the bridge generates a fresh `\\.\pipe\antigravity-acp-`
name with a random suffix, and Windows removes the pipe when its last handle closes. Neither transport opens a TCP port.

The token is random per runtime, independent of the endpoint name. The plugin drops connections on a missing or
incorrect token. Protect process arguments: they contain the token, and the Windows pipe uses the OS default access
controls. On Linux `/proc/<pid>/cmdline` may expose arguments to other users, but the private directory restricts
access to the socket. `agy`'s other children do not inherit the token. The server never runs a tool.

## A call, step by step

1. `tools/list` returns the session's bridgeable tools in deterministic name order. Before recording them, the
   plugin drops empty names, `.` and `..`, and names containing `/`, `\` or control characters. This keeps unsafe
   names out of both the MCP cache and the set used to recognize bridge permissions. Every request records the
   tools again (also when empty), and a
   call for a tool the session's latest request does not offer is refused with an MCP error result. `agy` reads the
   list once, at server start (`listChanged` is `false`), so a session opened by a request with nothing to bridge
   never gets the bridge in that `agy` process. Each tool carries `_meta["antigravity/alwaysLoad"]: true`
   (`ALWAYS_LOAD`): since agy 1.5.26 a client's MCP tools otherwise load lazily, and the model would see only the
   generic `call_mcp_tool`, without the tools' names, their descriptions or the Code Mode catalog.
2. `agy`'s permission request for `mcp_opencode_<tool>` or `mcp_opencode_<8-hex>_<tool>` (when multiple sessions share
   one `agy acp` process, `agy` disambiguates colliding `opencode` server names with an 8-hex-character hash suffix),
   with `<tool>` bridged for that session, is allowed at once, and its `tool_call` updates are not streamed: OpenCode
   applies its own rules and shows the call when it runs the tool. Any other name (`mcp_opencode_db_query` from a server
   `opencode_db`) goes through OpenCode's rules and is streamed.
   The AI SDK function tools OpenCode 2.5.1 passes to `doStream` carry no guaranteed read-only annotation.
   The bridge leaves `readOnlyHint` unset, including for `execute`, which can dispatch writes. `agy` 1.6.0's
   Auto mode can use that hint to approve a call, so a tool name or description alone cannot supply it.
3. A `tools/call` **parks** the turn: the model call gets a plain `tool-call` and, after a 300 ms settle window
   (`PARK_SETTLE`, for calls made together) and once `agy`'s own tool calls of the step have their results,
   `finish` with `tool-calls`. OpenCode can start the tool as soon as it sees `tool-call`; it cannot return the result
   until the step ends. The ACP prompt stays open. `PARK_WAIT` (15 s from the first bridged call of this step) bounds
   both waits, even when later calls restart `PARK_SETTLE`. At the deadline, open calls are settled with
   `Still running in agy: …` and the model call parks anyway
   (decided 2026-12-14). A `run_command` with `IsDaemon` stays `in_progress` over ACP while `agy` goes on, so an
   unbounded wait held the bridged call until `agy` cut it at 3 minutes (see `docs/verified-facts.md`).
4. The next `doStream` whose prompt ends with those `tool-result`s answers the MCP calls (a call of that step with no
   result is answered with an error) and streams the rest of the turn, starting with the updates buffered while
   parked. OpenCode's mid-session harness notices (`role: "system"` updates such as an edited `AGENTS.md` and
   subdirectory `metadata.instruction.paths` notices) are dropped in the `context` hook, and `<system-update>` blocks
   are also skipped by `toAcpPrompt`, so they neither reach `agy` nor look like new user input that would cancel the
   parked turn. OpenCode 2.7.0 presents `experimental.step` messages as `user` without a required metadata tag.
   For new user-role messages with IDs the inbox hasn't delivered, the plugin checks `session.context()` and
   drops `synthetic` entries written directly to history. It keeps delivered IDs until the execution ends so
   retries and foreground compaction can distinguish inbox text from step context. If delivery went unobserved
   (for example, during plugin reload), synthetic text is omitted. Stored `user` and `skill` entries remain.

## What `agy` is told about the tools (the mixed mode, decided 2026-12-05)

- **The rules**, appended to `agy`'s system prompt: a **new** ACP session that gets the bridge also gets
  `_meta.antigravity.systemPrompt.append` on `session/new`, when `agy` advertises it in `initialize`
  (`agentCapabilities._meta.antigravity.systemPrompt.append`). By default `TOOLS_RULES` in `src/opencode/tools/`,
  the same fixed text for every session: the opening (prefer suitable editor tools by default, discover relevant
  Code Mode tools when needed, favor specialized editor tools when both options fit, respect denials,
  use private input for secrets, rendering for previews and rich choices, and an available workspace index for repeated
  queries over large logs or documents, retrieving excerpts rather than whole sources; `execute`'s description
  lists what its code reaches) and the closing
  (agents only on request, no background or automated runs, questions through `agy`'s own `ask_question`, given the 3-minute limit). Never on
  `session/resume` or `session/load` (the session keeps the text, and resending adds a copy), never for the catalog
  read, never without the bridge.
- **The Code Mode catalog**, added after a blank line to the bridged `execute`'s description in `tools/list`
  (`withCodemodeCatalog`, through the bridge's `describe`): `agy` learns of the tools `execute` reaches only here
  (OpenCode keeps its own catalog in its system prompt, which `agy` never gets). It is built each time `agy` starts
  the bridge's server for a session (new, resumed or loaded, in any `agy` process), so it follows the tools
  registered since; the OpenCode registry (`context.tool.list()`, each session's location's) is read then, at most
  2 s waited for. One line per group (namespace or shared ID prefix) naming its members without the prefix (at most
  8, then `+N`), or per single tool with its description's first sentence (`list()` returns no namespace
  descriptions), each line at most 160 characters; and, when `execute`'s description names its `` `search` ``
  function (OpenCode 2.4.5: its catalog is partial), the fixed line `TOOLS_PROMPT.search`, with or without the
  groups. Over `catalogLimit` (default `CATALOG_LIMIT`, 4,096 characters), lines lose their sentences from the end,
  then whole lines go from the end, counted by `- …and N more groups`; the heading and the `search` line always stay.
- **Skill IDs**, added to `skill`'s description in the provider-scoped `context` hook before the ACP session opens.
  `skillCatalog` intersects the location's `context.skill.list()` with IDs in the session's `core/skill-guidance`
  metadata. The metadata stays local. Only registered IDs with descriptions and automatic invocation enabled are
  listed. Missing metadata, ambiguous nested skill entries or a registry failure leaves the tool unchanged. On resume, any
  system update also suppresses the list because the initial guidance may still include revoked IDs. The list uses
  its own `catalogLimit` budget and stops before the first ID that would exceed it. OpenCode still checks each call.

`readOptions` resolves [custom instructions](../README.md#custom-instructions) before the runtime pool chooses a
process. The resolved `toolsPrompt` is `true` for the default rules and both catalogs, a string for the complete
note (the rules followed by a blank line and custom text, or only custom text; both catalogs stay), or `false` to
disable guidance and catalogs. The rules and catalogs keep the work with `agy` and leave OpenCode's system prompt,
instructions and conversation local. MCP server `instructions` do not reach the model.
The appended text is frozen at `session/new`, so a catalog there would miss tools that register
late (22 at setup, 55 after 20 s); the rules never change, and both channels reach the model whole (see
`docs/verified-facts.md`).

Indexing is a tool capability, not a second conversation. The plugin neither copies previous turns into an index
nor runs a command through another tool on its own. The agent chooses the source and queries under the same
permissions as other bridged calls. Only offer an index whose storage and access scope suit the workspace.
The note is conditional: it registers no tools and assumes no particular provider or tool ID.

## Questions: `agy`'s `ask_question` as OpenCode's `question` (decided 2026-12-11)

Not a bridged tool: `agy` keeps its own `ask_question`, and the client advertises form elicitation, so `agy` sends
`elicitation/create` (see `docs/verified-facts.md`). The runtime turns the form into a call to OpenCode's `question`
tool (`questionFormOf` in `src/opencode/elicitation/`) and hands it to the turn runner like a bridged call, with
`replaces` naming `agy`'s `ask_question` call: that call is settled when the `question` call is streamed (or never
streamed, if it comes later), so the model call parks. The resuming model call's `question` result becomes the form's
answer (`elicitationAnswer`): labels back to their values, a typed answer to the field's `_other`. The MCP deadline
does not apply, but the parked turn still expires after an hour.

The adapter shows constraints and defaults as hints. Only the user's choices count: all questions returned as
`Unanswered` means `decline`; a dismissed or failed call means `cancel`. A partial answer must include every required
field. Invalid input cancels the whole form rather than silently dropping a value or returning an invalid `accept`.
Checks cover choices, selection counts, numeric bounds, Unicode code point lengths, dates, date-times, email, absolute
URIs and simple patterns. Only anchored patterns up to 256 characters with simple literals or character classes and
at most one trailing repetition are compiled. More complex expressions go through the unsupported-form path instead
of running an unbounded regular expression in the editor.

The runtime refuses the form with an error, so `agy` asks in the chat as before, when the ACP session has no OpenCode
session, `question` is not among the session's bridged tools, or the form holds a field `question` cannot ask (an
array without choices, an unknown type). The rules tell `agy` to ask with `ask_question` rather than the bridged
`question`, which would stop at 3 minutes. For a simple visual decision the rules suggest finishing the preview
call first, then using `ask_question` for the choice. A tool that collects the decision itself needs no second
question. Neither path replaces permission checks. Keep credentials in dedicated private input, never in a question.

The plugin advertises only `elicitation.form` and needs the session to route it. Do not infer support for forwarding
an MCP server's requests from the capabilities `agy` advertises to that server: see
[MCP elicitation in ACP sessions](verified-facts.md#mcp-elicitation-in-acp-sessions).

## Edge cases, as built

- A parked turn is cancelled when OpenCode publishes `session.execution.interrupted`, `.failed` or `.succeeded` for
  its session (checked with OpenCode 2.4.3: none is published between the steps of a parked turn), when new user
  input or a manual compaction arrives for the session, and after one hour (`PARK_TTL`). New input waits at most
  10 s (`PREVIOUS_TURN_TIMEOUT`) for the old turn to end, then configures the session and starts.
- `agy` cutting a call OpenCode has not answered (its 3-minute limit, `notifications/cancelled`) cancels the whole
  ACP turn (decided 2026-12-02). The late result's `doStream` streams what was buffered and an `error` that names
  the tool, how long it waited and whether the step had parked. A result no live turn
  issued gets a stream with only `finish` `stop`.
- A cancelled turn ends with an `error` part. A preceding `finish` carries the token usage or fork point when
  available: OpenCode 2.5.1 records both on the failed step and reports the error instead of an unknown finish.
  The first cancellation wins even if `session/prompt` then rejects or returns `end_turn`. The error says
  why the runner cancelled it (`agy` cut a call, new input, OpenCode aborted or interrupted, the parked turn expired,
  the plugin shut down), or that `agy` gave no reason.
- When `ctx.permission.assert` refuses one of `agy`'s own calls, `agy` reports it as "user denied" whatever the
  cause. The runner records OpenCode's reason (`refusalReason`: the error's message, else its tag) and the call's
  failed result starts with `OpenCode refused this call: <reason>`. `agy` itself still gets only the reject option.
- `agy` starts one bridge server per ACP session and stops it on `session/close` (see `docs/verified-facts.md`), so
  the runtime keeps the number of servers to the sessions in use: an ACP session with no operation of its own (no
  turn, parked or streaming, no configure or title read) for `idleTimeout` is closed alone, and the next turn resumes
  it with the bridge (decided 2026-12-07). The close is not an operation of `agy`: it never delays the process's own
  idle close. Reopening a session that is still closing waits for the close. `session.deleted` ends the session's
  open turn, closes its ACP session and drops its saved ACP session ID (`runtime.forget`). One shared server for
  every session is not possible over ACP `mcpServers`.
- If the bridge cannot listen, `agy` starts without it (logged) and sessions get `mcpServers: []`.
- Manual mode (the bridge in the user's `mcp_config.json`, to lift the 3-minute limit) is **not supported** in v1:
  the per-runtime socket and token exist only in the arguments of the entry the plugin passes over ACP, and handing
  them over through `agy`'s environment would give them to every child of `agy`. Such a server finds no plugin: it
  lists no tools and fails calls.
- OpenCode 2.4.3 sends a failed tool as `text` holding `{"error":{"type","message"},"content":[]}`; it is answered
  with `isError`.
- With `tools` on, a request whose prompt ends in tool results and that no live turn issued gets an empty `finish`
  `stop`; with `tools` off it is refused as before ("no new user input").
- An automatic compaction folds the message that set it off into the checkpoint, which the plugin never sends.
  OpenCode can reuse a summary prepared before the message arrived. For sessions with a saved ACP ID the plugin
  matches `session.inbox.enqueued` to `session.inbox.delivered` by ID, so `session.compaction.started` can save
  the delivered input even without a new hook call. A foreground `compaction` hook reads the input back from the
  session too. `pendingInputOf` preserves attached skills, text and files; synthetic text and skill activations
  alone cannot start a turn. Only the next `doStream` can use the input, and only without new input or tool results.
  Events reach the plugin a little after OpenCode publishes them, and a precomputed summary runs no hook that would
  wait for them: a `doStream` that brings only the checkpoint, with no input recorded yet, waits at most 1 s
  (`PENDING_INPUT_TIMEOUT`) for `session.compaction.started` before it refuses the call.
  Compaction can also run between a parked `tool-calls` step and its resuming `doStream`:
  - When a manual compaction closes a parked turn and compacts `agy`, OpenCode's runner still follows the `tool-calls`
    step with one checkpoint-only `doStream`; the plugin records that the parked turn settled and ends that follow-up
    step locally with a short visible notice and `finish` `stop` (preventing both the "no new user input" error and
    OpenCode's empty-response synthetic continuation nudge) without calling `agy`.
  - For automatic compaction, the plugin records `session.tool.success` and `session.tool.failed`. The foreground
    hook fills in missing parallel results by call ID from `ctx.session.context`. New user input takes priority.
    Embedded images return as MCP images, other embedded files as labels, and external references as URIs.
    A checkpoint-only `doStream` resumes the parked turn or drains its buffered output if ACP has already ended.

  A failed compaction, a step on another provider (`session.step.started` with a different `providerID`), the end of
  execution or deletion discards the pending recovery, even when `/compact` finishes later.
