# opencode-plugin-antigravity-acp

<!-- cspell:words cemarta theshasha -->

## 0.20.1

### Patch Changes

- Context added by other plugins through OpenCode's `experimental.step` hook stays out of prompts sent to `agy`,
  including after automatic compaction. These messages no longer interrupt a turn waiting for a tool result.
- Updates the ACP SDK to 2.16.1, OpenCode plugin types to 2.7.0, OpenTUI to 0.9.18 and `diff` to 10.0.1.

## 0.20.0

### Minor Changes

- `agy` can now discover available OpenCode skill IDs in the shared `skill` tool's description. The list respects
  session guidance, skips manual-only skills and fits within `catalogLimit`. Thanks to
  [@theshasha](https://github.com/theshasha) for [#8](https://github.com/JoseGalRe/opencode-plugin-antigravity-acp/issues/8).
- OpenCode now shows full reads of `skills/<name>/SKILL.md` as `antigravity.skill`. Partial reads still appear
  as `antigravity.read`. Thanks to [@JosueGalRe](https://github.com/JosueGalRe) for
  [#10](https://github.com/JoseGalRe/opencode-plugin-antigravity-acp/pull/10).

### Patch Changes

- The tools bridge now uses a named pipe on Windows to avoid the `EACCES` error that disabled tool sharing.
  Thanks to [@theshasha](https://github.com/theshasha) for the diagnosis and workaround in
  [#7](https://github.com/JoseGalRe/opencode-plugin-antigravity-acp/issues/7).
- OpenCode finalizes text and reasoning as each model step ends, even while a background command is still running.
  Thanks to [@JosueGalRe](https://github.com/JosueGalRe) for this fix and the compaction changes in
  [#9](https://github.com/JoseGalRe/opencode-plugin-antigravity-acp/pull/9).
- Automatic compaction preserves pending tool results, including parallel calls and embedded images. Manual
  compaction ends the waiting turn with a short notice and avoids an extra prompt to `agy`.

## 0.19.0

### Minor Changes

- Set `"allowSubagents": true` to let OpenCode delegate tasks to `agy` in child sessions. Each child has its own
  ACP conversation and uses your Antigravity quota. Delegation is off by default. Thanks to
  [@cemarta7](https://github.com/cemarta7) for [#6](https://github.com/JoseGalRe/opencode-plugin-antigravity-acp/pull/6).

### Patch Changes

- OpenCode's system updates and instruction notices no longer interrupt a turn waiting for a tool result or reach
  `agy` as user input. Thanks to [@JosueGalRe](https://github.com/JosueGalRe) for
  [#5](https://github.com/JoseGalRe/opencode-plugin-antigravity-acp/pull/5).
- The plugin filters out messages OpenCode marks as automations, including in child sessions and when recovering
  user input after automatic compaction.

## 0.18.0

### Minor Changes

- OpenCode now shows `agy` commands, file writes and task updates as `shell`, `write` and `todowrite`. Expand
  `antigravity.read` and `antigravity.edit` in the TUI to inspect file contents and replacements. Edits include a
  unified patch when both file versions are available and the change fits the preview limits. `agy` still runs each
  tool. Thanks to [@JosueGalRe](https://github.com/JosueGalRe) for [#4](https://github.com/JoseGalRe/opencode-plugin-antigravity-acp/pull/4).

### Patch Changes

- Tool results now retain output and command exit codes when `agy` sends them before the final status update.

## 0.17.0

### Minor Changes

- Set `"autoRetry": true` in the plugin options to allow one visible, cancellable `continue` in the same `agy`
  conversation when a turn ends with `agy`'s terminal `⚠ NOT_FOUND (code 404): Requested entity was not found.`
  diagnostic. It is off by default, skips continuation after cancellations, permission refusals, or failed tool calls,
  and never retries quota / 429 or other warnings.

### Patch Changes

- Turns that end with `agy`'s standalone `\n⚠ …\n` diagnostic chunk (including transient 404s and quota / 429
  messages) and `end_turn` are now reported to OpenCode as failed turns instead of clean stops, while preserving any
  partial answer, usage, and fork point.
- Session prompts cancelled before dispatch (for example while waiting for a usage read or session resume) now abort
  immediately without sending the prompt to `agy`.

## 0.16.3

### Patch Changes

- OpenCode's `subagent` tool is no longer bridged to `agy`, so delegating to a subagent uses `agy`'s native
  `invoke_subagent` within the same turn instead of spawning a child OpenCode session that fails on Antigravity.
  Fixes [#3](https://github.com/JoseGalRe/opencode-plugin-antigravity-acp/issues/3).

## 0.16.2

### Patch Changes

- On Windows, starting `agy acp` from an OpenCode service no longer opens an extra console window.
  Thanks to [@Zozi96](https://github.com/Zozi96) for the fix in [#2](https://github.com/JoseGalRe/opencode-plugin-antigravity-acp/pull/2).

## 0.16.1

### Patch Changes

- When `agy` reports variants per model (`agy` 1.6.0 and later), OpenCode now offers only the thinking levels each model
  actually supports (for example `low`–`high` on Carbon, `low`–`xhigh` on Neon and Hydrogen, and no level selector on
  Orchestrator). Older saved catalogs with global levels refresh automatically on upgrade while keeping learned context
  windows, and stale or unsupported levels are skipped against the live selector instead of rejecting the turn.
- The tools bridge now lists OpenCode tools in deterministic name order across reconnections and drops unsafe MCP tool
  names (empty names, `.` and `..`, path separators, and control characters).

## 0.16.0

### Minor Changes

- Run `/agy-usage` to see the current conversation's context window and total token count alongside your account
  quota. These counts are available when the session is open, idle and offers `/usage`. RPC clients can pass
  `sessionID` to `antigravity.usage` to request them without sharing them with other sessions.
- Rewind a conversation in OpenCode and continue from the last retained answer, even after a restart. If `agy`
  cannot safely fork at that turn, the plugin starts a fresh conversation instead of restoring discarded messages.
  Partial forks require `agy` 1.5.28 or later.
- Set `toolsPromptMode` to `append` or `override` and supply `toolsPromptText` to customize the plugin's tool
  guidance in new conversations. You are solely responsible for your instructions and their consequences.
  Existing `toolsPrompt` settings still work when you omit the mode.

### Patch Changes

- Switching models now accounts for changes to `agy`'s thinking level when applying your selected variant.
- A one-time permission decision in OpenCode can no longer become a permanent rule in `agy`. If only a permanent
  option matches, the plugin cancels the request.

## 0.15.3

### Patch Changes

- In new conversations, the plugin asks `agy` to discover relevant tools through Code Mode and favor OpenCode's
  specialized tools when both options fit. `agy` still chooses each tool and can use its own when better suited.

## 0.15.2

### Patch Changes

- The GitHub release again carries the plugin as `opencode-plugin-antigravity-acp-<version>.js`. The 0.15.1 GitHub
  release has no file and can no longer get one; this version holds the same plugin, and 0.15.1 stays available on
  npm.

## 0.15.1

### Patch Changes

- A command `agy` leaves running in the background, such as a dev server, no longer holds back OpenCode's tools until
  `agy` gives up on them after three minutes and cancels the turn. After at most 15 seconds the command shows as
  still running in `agy`, and OpenCode's tool returns its result.
- A cancelled turn now ends with an error that says why, such as which OpenCode tool `agy` stopped waiting for and
  for how long, instead of "The provider response ended with an unknown finish reason." The step keeps its token
  usage and its fork point.
- When OpenCode refuses one of `agy`'s own tools (a deny rule, your decline, a session nobody can approve), the tool's
  result in OpenCode now starts with OpenCode's reason. `agy` itself still only reports "user denied".
- The message that sets off OpenCode's automatic compaction now reaches `agy`, also when OpenCode applies a summary it
  prepared in the background. Before, that turn failed with "Antigravity runs a turn only for new user input".
  OpenCode's automatic continuations and background results alone still never start a turn.

## 0.15.0

### Minor Changes

- In new conversations, the default tool instructions encourage `agy` to consider suitable OpenCode tools first.
  These include private input for secrets, visual previews and a reusable index for repeated questions about large
  documents. `agy` still chooses each tool and respects permissions and cancellations.
- For a simple choice between previews, `agy` can show them first and ask you to choose in OpenCode's question
  form. The preview finishes before you decide, so the three-minute MCP deadline does not cut your choice short.
  The plugin keeps a parked turn for up to an hour.

### Patch Changes

- Question forms now show constraints and suggested defaults. The plugin checks your answers before sending them
  to `agy` and cancels invalid replies instead of accepting incomplete or out-of-range values. Skipping every
  question declines the form.

## 0.14.0

### Minor Changes

- When `agy` asks you something with its own `ask_question` tool, OpenCode now shows it as its question form (choices,
  several at once, or your own answer) and `agy` waits for your answer as long as it takes, with `agy` 1.5.29 or later.
  Before, `agy` wrote the questions in the chat and was told to prefer plain text, since OpenCode's tools that wait
  for you stop after 3 minutes. Without OpenCode's `question` tool, or for a form it cannot show, `agy` still asks in
  the chat.

### Patch Changes

- `agy`'s own tool calls now show the file they work on (`edit_file`, `read_file`, `write_file`) or their command and
  title (`run_command` and the rest) in OpenCode's tool rows, which were empty before.

## 0.13.1

### Patch Changes

- When `agy` answers a turn with `Session not found` (`-32002`), the plugin now resumes the session, sets its model
  and options again and sends the turn once more, instead of failing that turn and every later one until `agy` or
  OpenCode restarted. `agy` refuses such a turn before running it, so it is sent only once.

## 0.13.0

### Minor Changes

- Forking an `antigravity` session at an earlier message now keeps `agy`'s conversation up to that point, with
  `agy` 1.5.28 or later: the fork's `agy` conversation stops after the last turn it kept. Before, only a fork of the
  whole session did; one cut earlier started a new conversation. This works for turns answered by this version or
  later. A cut between a message and its answer, or an older `agy`, still starts a new conversation.
- A quota window `agy` cannot measure (`agy` 1.5.28 leaves its share out) now shows as "quota info unavailable" in the
  terminal UI instead of disappearing.

## 0.12.1

### Patch Changes

- Calling an OpenCode tool from a second or later session sharing the same `agy` process no longer hangs for three
  minutes. `agy` disambiguates the bridge's MCP server name with an 8-hex-character suffix
  (`mcp_opencode_<hash>_<tool>`), which the plugin now recognizes as a bridged call.

## 0.12.0

### Minor Changes

- OpenCode's terminal UI now shows your Antigravity quota. `/agy-usage`, or **Antigravity usage** in the command
  palette, opens a table with the Gemini models' 5-hour and weekly windows, then the other models' as **Others**: how
  much of each is used and when it resets.
- The session sidebar keeps the same figures under **Antigravity**, updated after each turn. By default it shows only
  in sessions that have used an `antigravity` model; the new `sidebar` option (`"session"`, `"always"` or `"off"`)
  changes that, and **Antigravity: toggle sidebar** in the palette hides or shows it, remembered across restarts.
- The terminal UI part comes with the npm package or the repository's folder. The single `.js` file attached to a
  release is still the whole provider, without it.

## 0.11.1

### Patch Changes

- Audio and video you attach by path, such as `@clip.mp4`, now reach Antigravity too. 0.11.0 read back only files
  pasted or uploaded into the message, so a file named by its path still reached the model as "this model does not
  support video input".

## 0.11.0

### Minor Changes

- Audio and video you attach in OpenCode now reach Antigravity. OpenCode 2.5.0 hands them only to models on Google's
  own APIs and gives any other model "this model does not support audio input" in their place, so `agy` never saw
  them. The plugin now reads the file back from your message as OpenCode stored it and sends it to `agy` in place of
  that refusal, up to 20 MB (`agy` 1.5.27 or later); its model hears or watches it with no tool call. OpenCode's own
  history keeps the refusal, and the file goes only with that turn.
- In OpenChamber this does not work yet: OpenChamber replaces audio and video with a note naming the saved file
  before OpenCode sees them. The 0.10.0 notes said audio and video went in the prompt; until this version they did
  not reach `agy` at all.

## 0.10.0

### Minor Changes

- PDFs, audio and video up to 20 MB now go in the prompt itself with `agy` 1.5.27 or later, and its model reads them
  directly. Larger files, other kinds, and media with an older `agy` are still written to a temporary file that `agy`
  reads with its own tools. Antigravity models now accept audio and video attachments.
- Forking a whole `antigravity` session in OpenCode now continues `agy`'s conversation in the fork (`agy` 1.5.23 or
  later). A fork cut at an earlier message starts a new `agy` conversation, as before.
- The plugin registers an RPC, `antigravity`, whose `usage` method answers what `agy usage` reports: the weekly and
  5-hour limits of each model group, as the share left and when it refreshes. It is read again after each turn,
  cached for a minute and announced with the `updated` event, and spends no quota.

### Patch Changes

- With `agy` 1.5.26 or later the model saw OpenCode's tools only behind a generic `call_mcp_tool`, without their
  names or descriptions (so neither the Code Mode catalog). They show as `mcp_opencode_<tool>` again.

## 0.9.1

### Patch Changes

- Setting `models` to `"all"` now lists Claude and the other models `agy` offers on the next start. Before, a model
  list saved while `models` was `"gemini"` kept showing only Gemini models until a conversation ran. The saved list now
  records the `models` setting it was made under, and a list that lacks models is read from `agy` again.

## 0.9.0

### Minor Changes

- Conversations you are not using no longer keep their `opencode` MCP server running. `agy` starts one such server per
  conversation and stopped it only when `agy` itself closed, so every conversation opened since then kept one alive. A
  conversation with no turn for `idleTimeout` (10 minutes by default) is now closed on its own while `agy` keeps
  running, and its next turn resumes it where it left off; `0` keeps conversations open as before.
- Deleting a session in OpenCode closes its Antigravity conversation at once, ends a turn still waiting on a tool, and
  forgets the saved conversation, so the plugin no longer tries to resume it.

## 0.8.0

### Minor Changes

- OpenCode's tools now reach Antigravity inside `agy`'s own loop: the plugin passes them to `agy acp` as an MCP server
  named `opencode` (skills, questions, subagents, Code Mode's `execute`, tools of other plugins and MCP servers).
  OpenCode runs each call under your permission rules and shows it in its UI, and the result goes back to the same
  `agy` turn. Tools `agy` has its own of (`read`, `edit`, `shell`, `webfetch`…) are not passed. `agy` starts the
  server with `node`, so Node.js must be on your `PATH`; `"tools": false` turns it off.
- `agy` is told about these tools with a short fixed note at the end of its system prompt and, when Code Mode's
  `execute` is passed, with the Code Mode catalog in `execute`'s description, rebuilt each time a conversation starts
  or resumes. Nothing of OpenCode's system prompt, your instructions or the conversation is sent. New options:
  `toolsPrompt` replaces the note with your own text or turns both off, and `catalogLimit` caps the catalog
  (4,096 characters by default).
- New `excludeTools` option: tools never passed to `agy`, by whole name or Code Mode namespace, `*` matching any run of
  characters (`["review_*", "mdn_mozilla"]`).
- New `models` option: `"gemini"` (the default) lists only Gemini models, as before; `"all"` also lists Claude and any
  other model `agy` offers, at your own risk and under that model's terms (see the README's Terms of service). A model
  outside the chosen scope is refused, also one named by hand in OpenCode's config.
- Supports OpenCode 2.4.5, tested with `agy` 1.5.25.

### Patch Changes

- The bridge's MCP server stops quietly when `agy` closes its end, instead of crashing with `EPIPE`.
- The README gains an options table and explains which copy runs when the plugin is installed twice.

## 0.7.0

### Minor Changes

- Session titles now sync from the short titles `agy acp` generates automatically (via `session_info_update`
  notifications and `session/list`), replacing the provisional truncated first message without sending any extra
  prompts or overwriting manual renames.

## 0.6.2

### Patch Changes

- Preserved the prompt cache read/write ratio when capping multi-step turn usage to `usage_update.used`, so the
  session's prompt cache percentage stays accurate instead of dropping to `0.0%` after turns with tool calls.

## 0.6.1

### Patch Changes

- Replaced the Mermaid sequence diagram in the README with an ASCII diagram so it renders cleanly on npm as well as
  GitHub.
- Expanded the test suite to 100% coverage across every source file (`statements`, `branches`, `functions`, `lines`)
  and added `pnpm test:coverage`.

## 0.6.0

### Minor Changes

- Conversations survive restarts: the plugin saves each OpenCode session's ACP session ID and reopens it with
  `session/resume` on the next turn (or manual `/compact`), falling back to a new session if resuming fails.
- `agy acp` now closes automatically after 10 minutes with no active turns, freeing its memory and child MCP servers
  while idle, and restarts transparently on the next turn. Configure the delay with the new `idleTimeout` option
  (`"30s"`, `"10m"`, `"1h"`, or `0` to disable).

### Patch Changes

- Token counts on multi-step turns (with tool calls) no longer exceed the context window: when `agy`'s cumulative
  per-turn usage sums multiple internal model calls, the plugin caps it to the actual context occupancy from
  `usage_update` so OpenCode's context percentage stays accurate.

## 0.5.0

### Minor Changes

- The plugin goes by its npm name, `@josegalre/opencode-plugin-antigravity-acp`, everywhere: as its plugin id in
  OpenCode, as the client name `agy` receives in `initialize`, and for the `agy` process it shares between projects. A
  copy of the plugin under another name no longer collides with it or shares its `agy`.

## 0.4.2

### Patch Changes

- Each version is now also released on GitHub, with its notes and the plugin file, and published to npm from GitHub
  Actions with npm provenance.

## 0.4.1

### Patch Changes

- Published on npm as `@josegalre/opencode-plugin-antigravity-acp`, under the MIT license: install it with
  `opencode plugin add @josegalre/opencode-plugin-antigravity-acp`. Built and published from GitHub Actions with npm
  provenance.

## 0.4.0

### Minor Changes

- PDFs and other attached files now reach `agy`: they are written to a private temporary directory, removed when
  OpenCode closes, and `agy` reads them with its own `read` tool. Before, `agy` silently ignored them.
- A message that starts with one of `agy`'s background commands (`/schedule`, `/goal`, `/teamwork`, `/boost`,
  `/swarm`, `/chief-of-staff`, `/claude-handoff`) is refused with a clear error, since they run outside your turn.
  Your skills and the other slash commands keep working.
- OpenCode no longer retries a failed Antigravity turn on its own; it used to send the same turn to `agy` up to 11
  times.

## 0.3.0

### Minor Changes

- Compacting an OpenCode session yourself now compacts the conversation in `agy`: the plugin runs `agy`'s `/compact`
  on its session (one turn of quota). Compactions OpenCode starts on its own still stay local, since `agy` compacts
  its context by itself.
- The summary OpenCode replays after a compaction is no longer sent to `agy` with your next message.
- New option `autoCompact` (`700000`, `800K`, `0.5M` or `80%`) sets when `agy` compacts on its own, through
  `AGY_CLI_AUTO_COMPACT_OVERRIDE`.

## 0.2.1

### Patch Changes

- Token usage reaches OpenCode: each turn records `agy`'s input, output, reasoning and cache-read tokens, so the
  session's context and token totals are no longer 0.

## 0.2.0

### Minor Changes

- One `agy` process per OpenCode server instead of one per open project: projects share it, each ACP session works in
  its own project's directory, and permission requests go to the project whose session asked.
- `agy` no longer starts with OpenCode once the model list is saved: it starts with the first Antigravity turn, and
  the session that turn opens refreshes the list.
- Each model's context window comes from what `agy` reports in its turns (`usage_update`), saved with the model list,
  instead of a fixed figure.

## 0.1.0

### Minor Changes

- First release: an `antigravity` provider for OpenCode 2.4 whose turns run in your own `agy acp`, the official ACP
  server of Antigravity CLI. The plugin is an ACP client, like Zed; it never contacts Google itself.
- The Gemini models `agy` offers appear as `antigravity/<model>`, with `agy`'s thinking levels as variants
  (`antigravity/gemini-4-neon#high`). The list is read from `agy` on the first start, saved, and refreshed on each
  start.
- One ACP session per OpenCode session: `agy` keeps the conversation, its thoughts stream as reasoning and its tools
  show as completed tool calls.
- `agy`'s permission requests go through OpenCode's permission rules: commands as `shell`, edits as `edit`, reads as
  `read`, searches as `grep`, fetches as `webfetch`, anything else as `antigravity`.
- Only your own turns reach `agy`: titles come from your first message, compaction records a note, and background
  generation and subagents with an `antigravity` model are refused (see Terms of service in the README).
- Options: `command` (the Antigravity CLI, `agy` by default) and `args` (extra `agy acp` flags such as
  `--sandbox`; `--cloud_code_endpoint` is refused).
- Ships as one self-contained `opencode-plugin-antigravity-acp-<version>.js`, with its dependencies' licenses in the
  file.
