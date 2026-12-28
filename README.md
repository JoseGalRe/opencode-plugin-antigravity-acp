# opencode-plugin-antigravity-acp

[![release](https://img.shields.io/github/v/release/JoseGalRe/opencode-plugin-antigravity-acp?label=release)](https://github.com/JoseGalRe/opencode-plugin-antigravity-acp/releases/latest)
[![npm](https://img.shields.io/npm/v/@josegalre/opencode-plugin-antigravity-acp?label=npm)](https://www.npmjs.com/package/@josegalre/opencode-plugin-antigravity-acp)
[![tests](https://img.shields.io/github/actions/workflow/status/JoseGalRe/opencode-plugin-antigravity-acp/publish.yml?label=tests)](https://github.com/JoseGalRe/opencode-plugin-antigravity-acp/actions/workflows/publish.yml)
[![coverage](https://img.shields.io/badge/coverage-100%25-brightgreen)](https://github.com/JoseGalRe/opencode-plugin-antigravity-acp/actions/workflows/publish.yml)
[![license](https://img.shields.io/github/license/JoseGalRe/opencode-plugin-antigravity-acp)](LICENSE)

Use your Google Antigravity subscription in [OpenCode](https://opencode.ai) through the official `agy acp` server.

> This is an independent community project. It is not affiliated with, endorsed by or sponsored by Google.
> Antigravity and Gemini are trademarks of Google LLC. Using it with your account is subject to Google's terms: read
> [Terms of service](#terms-of-service) first.

Antigravity CLI ships an [Agent Client Protocol](https://agentclientprotocol.com/) (ACP) server, `agy acp`, which
editors such as Zed, JetBrains IDEs and Xcode start as a subprocess to run the Antigravity agent in their own UI. This
plugin does the same for OpenCode: it is an ACP **client** that starts `agy acp` and speaks JSON-RPC over its stdio.
Only `agy` talks to Google.

> **Status: early development.** It is tested against a stand-in for `agy`, and inside a real OpenCode 2.5.0 with the
> real `agy` 1.5.27 and `antigravity/gemini-4-hydrogen`.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/architecture-light.svg" />
    <img src="docs/assets/architecture-dark.svg" width="100%" alt="opencode-plugin-antigravity-acp architecture: OpenCode and the ACP client plugin talk locally to the official agy acp subprocess over stdio JSON-RPC and the opencode MCP Unix socket; only agy connects over HTTPS to Google Antigravity" />
  </picture>
</p>

**Contents:** [Requirements](#requirements) · [Install](#install) · [Options](#options) ·
[What you get](#what-you-get) · [OpenCode's tools in Antigravity](#opencodes-tools-in-antigravity) ·
[Your quota](#your-quota) · [Terms of service](#terms-of-service) · [How it works](#how-it-works) ·
[Limits](#limits-and-roadmap) · [Development](#development)

## Requirements

- [Antigravity CLI](https://antigravity.google/docs/install?tab=cli) 1.5.0 or later, which has `agy acp`. Check with
  `agy acp --help`. We recommend 1.6.0 or later for its fix to per-turn forks after configuration changes.
  Some features need a newer `agy`; each says which. See the
  [Antigravity CLI changelog](https://raw.githubusercontent.com/google-antigravity/antigravity-cli/refs/heads/main/CHANGELOG.md)
  for changes by version.
- Signed in once: run `agy login` (`agy` 1.5.28 or later; over SSH it asks you to paste a code), `agy` interactively, or
  `agy acp --login`. `agy login --status` says whether you are signed in, and `agy logout` signs you out.
- OpenCode 2.4 or later.
- Node.js 26.13.1 or later on your `PATH` when OpenCode runs, for
  [OpenCode's tools in Antigravity](#opencodes-tools-in-antigravity) (`agy` starts the bridge as `node`).

## Install

**From npm.** Add it to OpenCode's global configuration:

```bash
opencode plugin add @josegalre/opencode-plugin-antigravity-acp
```

Or list it in `plugins` in your `opencode.json(c)`, with [options](#options) if you need them:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "@josegalre/opencode-plugin-antigravity-acp", // or "/path/to/opencode-plugin-antigravity-acp"
      "options": { "idleTimeout": "30m", "excludeTools": ["mdn_mozilla"] },
    },
  ],
}
```

**From a release.** Download `opencode-plugin-antigravity-acp-<version>.js` from the repository's releases and put it
in `~/.config/opencode/plugins/`. OpenCode loads it on its own, with the default options.

**From source.** Run `pnpm install && pnpm build` (pnpm 12.16.1 or later), then list the repository's folder in
`plugins` as above. `dist/index.js` holds everything the plugin needs, so the folder works without `node_modules`.

**More than one copy.** When the plugin is installed twice (a file in `~/.config/opencode/plugins/` and an entry in a
config, or a copy that another app hands OpenCode), OpenCode runs only one: an entry in your global
`~/.config/opencode/opencode.json` or a file in the global plugins folder wins over one passed through
`OPENCODE_CONFIG`, which wins over a project's `opencode.json`. A file dropped in the plugins folder cannot take
options; list the plugin in your global config to set them.

## Options

Every option is optional.

| Option            | Default     | What it does                                                                                                 |
| ----------------- | ----------- | ------------------------------------------------------------------------------------------------------------ |
| `command`         | `"agy"`     | The Antigravity CLI, from your `PATH` or an absolute path                                                    |
| `args`            | `[]`        | Extra `agy acp` flags, such as `"--sandbox"`                                                                 |
| `autoCompact`     | `agy`'s     | When `agy` compacts on its own: `700000`, `"800K"`, `"0.5M"` or `"80%"`                                      |
| `autoRetry`       | `false`     | [Send `continue` once](#recovering-from-a-404) after a specific terminal 404 warning                         |
| `allowSubagents`  | `false`     | Let OpenCode delegate tasks to `agy` in child sessions over ACP                                              |
| `idleTimeout`     | `"10m"`     | Close `agy`, and each conversation in it, after this long with no turns (`"30s"`, `"1h"`); `0` keeps them    |
| `tools`           | `true`      | Pass OpenCode's tools to `agy` as the `opencode` MCP server                                                  |
| `toolsPromptMode` | `"default"` | [Tool guidance](#custom-instructions): `"default"`, `"append"`, `"override"` or `"off"`                      |
| `toolsPromptText` | —           | Your instructions for `"append"` or `"override"`                                                             |
| `toolsPrompt`     | `true`      | Legacy boolean or replacement text, used only when `toolsPromptMode` is omitted                              |
| `catalogLimit`    | `4096`      | The most characters of the Code Mode catalog                                                                 |
| `excludeTools`    | `[]`        | Tools never passed to `agy`, by name or Code Mode namespace (`"review_*"`, `"mdn_mozilla"`)                  |
| `models`          | `"gemini"`  | `"all"` also lists Claude and any other model `agy` offers; read [Terms of service](#terms-of-service) first |
| `sidebar`         | `"session"` | When the TUI's sidebar shows your quota: in sessions that used `antigravity`, `"always"`, or `"off"`         |

### Recovering from a 404

When `agy` ends a turn with its standalone `\n⚠ …\n` diagnostic chunk (its own `messageId`, bare `⚠`) and
`end_turn`, the plugin reports the error to OpenCode (including quota / 429 messages). It keeps the partial answer.
This is a text check: it ignores a diagnostic copied from your prompt, and normal replies without `agy`'s exact
standalone chunk shape are left alone.

Set `"autoRetry": true` to allow one visible, cancellable `continue` in the same `agy` conversation for this exact
final warning:

```text
⚠ NOT_FOUND (code 404): Requested entity was not found.
```

`continue` is a new user message in `agy` and can spend quota, reuse stale results or repeat work. A 404 can be
permanent. The plugin skips the follow-up after a cancellation, permission refusal or failed tool call. Other
warnings, including 429, and a second failure are reported without another attempt. OpenCode's own retries stay off.

### Custom instructions

> [!WARNING]
> You alone are responsible for your custom instructions and their consequences, including data loss, quota use,
> violations of applicable terms and account restrictions. The plugin does not review their intent. Never include secrets.

To add your own guidance after the plugin's note, set these fields in the plugin's `options`:

```json
{
  "toolsPromptMode": "append",
  "toolsPromptText": "Prefer pnpm for package management. Reply in Spanish."
}
```

- `default` uses the plugin's note and ignores the text field.
- `append` adds your text after the note. `override` replaces only the note, not `agy`'s own system instructions.
  Both require nonblank `toolsPromptText` and keep the Code Mode catalog.
- `off` omits the note and the catalog. To disable tool sharing itself, set `tools` to `false`.

Start a new conversation after changing these settings. `agy` keeps the original note when it resumes a session.
The plugin sends the note only when the tools bridge is active and `agy` supports the system prompt extension.

An explicit `toolsPromptMode` takes precedence over `toolsPrompt`. Without a mode, the legacy `toolsPrompt` still
accepts `true` (default note), `false` or blank text (off), or a string (replacement note).

## What you get

- **A provider in OpenCode.** The Gemini models `agy` offers (every model with `"models": "all"`) appear under
  `antigravity/…`. Pick a thinking level as a variant, for example `antigravity/gemini-4-neon#high`. When `agy`
  lists variants per model, the plugin offers only those levels: in 1.6.0 Carbon goes up to `high`, Neon and
  Hydrogen to `xhigh`, and Orchestrator has no level selector. Older servers that omit this list use the session's
  levels. On upgrade the plugin refreshes a catalog with global levels and keeps learned context windows. It checks
  the live settings before applying a variant. If a saved choice is unavailable, the model keeps its current level.
- **One `agy` conversation per OpenCode session.** `agy` keeps the conversation; each of your messages is one turn.
  Its thoughts stream as reasoning and its text as the answer.
- **`agy` runs its own tools.** OpenCode shows recognized calls as `shell`, `write`, `todowrite`, `antigravity.read`
  or `antigravity.edit` without running them again. The `antigravity.` prefix keeps reads and edits expandable in
  the OpenCode TUI. Click a row to see the lines read or the requested replacements. Edit results include a unified
  patch when `agy` supplies both file versions and the change fits the preview limits. Other calls keep their ACP
  names. When `agy` asks permission, OpenCode's
  [permission rules](https://opencode.ai/docs/permissions/) decide: commands as `shell`, edits as `edit`, reads as
  `read`, searches as `grep`, fetches as `webfetch`, anything else as `antigravity`. With no matching rule OpenCode
  asks you. The plugin answers only for the current call. If `agy` offers only a permanent decision, the request
  is cancelled. Permissions already saved in `agy` can take effect before it asks OpenCode.
- **`agy` can use OpenCode's tools**: see [OpenCode's tools in Antigravity](#opencodes-tools-in-antigravity).
- **Attachments.** Text files and images go in the prompt, and so do PDFs up to 20 MB with `agy` 1.5.27 or later,
  which its model reads itself. Larger files, other kinds, and PDFs with an older `agy` are written to a private
  temporary directory, removed when OpenCode closes, and `agy` reads them with its own `read` tool. Audio and video
  up to 20 MB go in the prompt too: OpenCode 2.5.0 hands them only to models on Google's own APIs and sends any other
  model "does not support audio input" in their place, so the plugin reads the file back from your message as
  OpenCode stored it and sends that to `agy`. OpenChamber 2.10.2 sends both the file and a saved-copy note when the
  model declares the modality. A note alone cannot supply the media bytes. `agy` validates the actual file.
- **Forks keep the conversation.** Forking a whole `antigravity` session in OpenCode continues `agy`'s conversation in
  the fork (`agy` 1.5.23 or later). With `agy` 1.5.28 or later, so does a fork cut at an earlier message, between two
  turns: the fork's `agy` conversation stops after the last turn it kept. That works for turns answered by this
  version of the plugin or later, which records where each turn ends. A cut inside a turn (between a message and its
  answer), an older `agy`, or turns from an older plugin start a new `agy` conversation.
- **Rewind.** Once OpenCode commits a revert, the next turn forks after the last retained assistant answer with an
  `agy` turn reference. The pending cut survives a restart. Without a safe cut the next turn starts fresh.
- **Skills work; background commands are refused.** Your Antigravity skills and `agy`'s other slash commands
  (`/plan`, `/compact`) run as usual. A message that starts with a command that runs outside your turn (`/schedule`,
  `/goal`, `/teamwork`, `/boost`, `/swarm`, `/chief-of-staff`, `/claude-handoff`) gets an error instead; write the
  request without the leading command.
- **Recovery is opt-in.** OpenCode never resends your request. See [Recovering from a 404](#recovering-from-a-404).
- **Titles stay local; compaction belongs to `agy`.** Titles come from your first message. `agy` compacts the
  conversation on its own near its threshold. When you compact an OpenCode session yourself, the plugin runs `agy`'s
  `/compact`, which spends one turn of quota; when OpenCode compacts on its own, the plugin records a note and leaves
  the context to `agy`, and the message that set off that compaction still reaches `agy`.

## OpenCode's tools in Antigravity

`agy` gets the tools OpenCode offers in your session (skills, questions, Code Mode's `execute`, tools of
other plugins and MCP servers) as an MCP server named `opencode`; the model sees them as `mcp_opencode_<tool>`. Tools
`agy` has its own of are not passed: `read`, `write`, `edit`, `patch`, `glob`, `grep`, `shell`, `bash`, `subagent`,
`webfetch` and `websearch`. The bridge lists tools in name order and skips empty names, `.` and `..`, and names containing path
separators or control characters. Turn it all off with `"tools": false`.

**A call.** `agy` keeps the conversation and decides when to call a tool. The plugin hands the call to OpenCode, which
runs it like any of its own tool calls, under your permission rules and in OpenCode's UI; the result goes back to
`agy`, and the same turn goes on. `agy`'s own permission prompt for these calls is answered by the plugin, since
OpenCode checks the call itself. `agy` starts the server as `node <plugin file> --antigravity-acp-bridge …`, so Node.js
must be on your `PATH`.

**What `agy` is told by default:**

1. **A short note at the end of `agy`'s system prompt**, sent once per conversation (`agy` keeps it, never with your
   messages), the same for every conversation: these tools belong to OpenCode, the editor you talk through. `agy`
   decides each call. The note asks it to discover relevant tools through Code Mode when needed and to favor
   specialized editor tools when both options fit. It also asks `agy` to prefer private secret forms and visual previews; respect
   denials and cancellations; prefer a workspace index, if offered, for repeated questions
   about large logs or documents; use agents only when you ask for one; create no schedules,
   automations or other background runs; and ask you questions with its own `ask_question`, which OpenCode shows as
   its question form (below). For a simple choice between visual previews, the note suggests showing the labeled
   previews first, without waiting for input, then asking which one you prefer.
2. **The Code Mode catalog, in `execute`'s description**, when Code Mode's `execute` is among the tools: one line per
   group of tools its code can reach (`- mdn_mozilla: get-compat, get-doc, search`), and how to find the rest with
   `await search("<words>")`. It is read from OpenCode each time a conversation starts or resumes.

Neither copies OpenCode's system prompt, instructions or conversation. Together they cost a few hundred tokens per
model call (Gemini caches them). `catalogLimit` caps the catalog (4,096 characters, about 1,000 tokens, by default),
dropping descriptions first, then whole groups. See [Custom instructions](#custom-instructions) to change the note
and [`docs/tools-bridge.md`](docs/tools-bridge.md) for the protocol details.

**Leaving tools out.** The plugin names no other plugin's tools. Two generic ways keep a tool away from `agy`:

- The `excludeTools` option: patterns matched against a tool's whole name or its Code Mode namespace, `*` standing for
  any run of characters (`"excludeTools": ["review_*", "mdn_mozilla"]`). A matched tool leaves both the `opencode`
  MCP server and the Code Mode catalog.
- From another plugin, OpenCode's session `context` hook scoped to this provider removes tools before they reach any
  Antigravity request:
  `context.session.hook('context', (event) => { delete event.tools['some_tool']; }, { providerID: 'antigravity' })`.
  It covers the tools OpenCode offers directly, not those inside Code Mode's `execute`.

**Questions.** When `agy` asks you something with its own `ask_question` tool, OpenCode shows it as its question form
(choices, several at once, or your own answer). The MCP deadline does not apply; the plugin drops a parked turn
after an hour. This needs `agy` 1.5.29 or later and OpenCode's `question` tool among the tools passed to `agy`
(not left out with `excludeTools`);
otherwise, or for a form OpenCode cannot show, `agy` writes the question in the chat and you answer with a message.
Defaults are hints; the plugin never picks one for you. Skipping every question declines the form. Dismissing it,
leaving a required answer out of a partial reply or giving an invalid answer cancels it. Keep secrets out of questions.

**The 3-minute limit.** `agy` stops waiting for an MCP tool after 3 minutes. A tool OpenCode takes longer to answer (a
long-running plugin tool, a permission prompt, OpenCode's `question` called directly) **ends the Antigravity turn**: the plugin cancels
it, and what `agy` had said shows when the tool finishes, followed by an error that names the tool and how long `agy`
waited. Send a new message to go on. The limit cannot be changed for the server the plugin passes (still so with `agy`
1.5.30), and adding the bridge to Antigravity's own `~/.gemini/config/mcp_config.json` (where `timeoutSeconds: -1`
lifts it) is not supported yet: the bridge reaches OpenCode through a socket and a token that change with every `agy`
process. OpenCode can run a tool as soon as it receives the call. To let it return the result, the plugin waits at
most 15 seconds from the step's first bridged call for `agy`'s own tools to finish. Any still open (a dev server, or
a slow command) show as still running in `agy`; only `agy` receives their eventual results.

**Why a tool or turn failed.** A turn the plugin or `agy` cancels ends with an error that says why, not "an unknown
finish reason". When OpenCode refuses one of `agy`'s own tools (a deny rule, your decline, an unattended session),
`agy` only says "user denied"; the call's result in OpenCode starts with OpenCode's own reason.

**Other details.** `agy` reads the tool list when a conversation first reaches it: a conversation whose first message
offered no tool to pass gets none until `agy` restarts, and a tool removed later is refused when `agy` calls it. If the
bridge cannot start, the plugin logs it and runs `agy` without OpenCode's tools.

## Your quota

The plugin registers an RPC, `antigravity`, in each OpenCode location. Its `usage` method answers what `agy usage`
reports: the weekly and 5-hour limits of each model group, as the share left and when it refreshes. A limit whose share
`agy` does not know (`agy` 1.5.28 leaves it out) has no `remaining`, and the terminal UI shows it as unavailable
rather than used up. It is read again
after each turn and cached for a minute, and spends no quota; the `updated` event (`rpc.antigravity.updated`) carries
each change. Call it on the OpenCode server as
`POST /api/rpc/antigravity/usage?location[directory]=<project>` with `{"input": {}}`, or `{"input": {"refresh": true}}`
to skip the cache. Include `"sessionID": "ses_…"` in `input` for a point-in-time reading of the current conversation.
If the session is already open, idle and advertises `/usage`, the plugin asks `agy` for the context tokens `used`,
the context window `size` and the `total` token count. These counts appear under `session` only in that response,
never in the shared cache or events. An unavailable or unrecognized report leaves the account figures intact.

In the terminal UI, **Antigravity usage** in the command palette (or `/agy-usage`) shows the current session's
context when available, followed by the Gemini models' 5h and
weekly windows, then the other models' as **Others**: how much of each is used and when it resets. The session sidebar
keeps the account figures under **Antigravity**, updated after each turn: by default only in a session that has used an
`antigravity` model (the `sidebar` option changes that), and never while `agy` reports no quota (not signed in, or
signed in with an API key). **Antigravity: toggle sidebar** in the palette hides the section or shows it again; the
TUI remembers that across restarts, ahead of the option. The TUI part is
`dist/tui.js`, the package's `./tui` export: it loads with the npm package or the repository's folder, not with the
single file from a release.

## Terms of service

**Read this before using it with a subscription.** Google updated Antigravity's
[terms](https://antigravity.google/terms) on 2026-11-30. §6 now permits running the unmodified harness through its
supported interfaces: wrapping it with a third-party interface over ACP, calling it as a tool or subagent, running it
headless, and configuring it through "custom agents, MCP servers, skills, rules, hooks, plugins, or supported prompt
extensions". It still forbids using Antigravity's credentials (OAuth tokens) in third-party software, modifying or
bypassing the runtime, using the harness as a raw model proxy for an external agent loop or inference backend, and
sharing entitlements. Under §6, a violation may suspend Antigravity access, with an appeal path, without affecting
the rest of your Google account. [Support has confirmed the interfaces](https://discuss.ai.google.dev/t/210892/2),
not individual plugins.

The plugin keeps to that description:

- It is an ACP client of the unmodified `agy acp`, and never touches `agy`'s credentials or backend.
- `agy` keeps the agent loop: it runs its own tools, and OpenCode's tools reach it only as an MCP server that `agy`
  calls when it decides to. A tool result resumes that same ACP turn. The note on those tools goes through `agy`'s
  own system prompt extension.
- Your input starts each interactive turn. With [`autoRetry`](#recovering-from-a-404) enabled, the plugin may send
  one `continue` during that request. Titles and automatic compaction never reach `agy` (a compaction you ask
  for runs `agy`'s `/compact`). Background generation is always refused.
- Set `"allowSubagents": true` to let an OpenCode agent delegate a task to an `antigravity` model. Each child
  session uses its own ACP conversation and spends your Antigravity quota. `agy` still decides which tools to call.
  The option does not expose OpenCode's `subagent` tool to `agy`.
- The plugin filters out messages OpenCode marks as automations, even in child sessions and after automatic
  compaction. Keep scheduled and automated runs off `antigravity` models: without those markers the plugin
  cannot distinguish them from your own input.

**Models.** By default the plugin offers only Gemini models, although `agy` lists Claude too. A
[reply on Google's forum](https://discuss.ai.google.dev/t/conflicting-guidance-on-using-t3-code-with-personal-google-ai-subscriptions/197131)
(2026-11-02) called an ACP client with "the Gemini models in your plan" compliant and reserved the others for Google's
own surfaces. The [current ACP guide](https://antigravity.google/docs/ide/extensions/acp/) says every client receives
the models available to the account. That does not explicitly resolve the earlier guidance. Under §8, choosing a
third-party model also binds you to that model's terms ([Anthropic's commercial terms](https://www.anthropic.com/legal/commercial-terms)
for Claude). `"models": "all"` lists and runs every model `agy` offers; you take that risk on yourself.

None of this is a guarantee: the decision is Google's, and the risk is yours. Questions go to
[Google's Antigravity forum](https://discuss.ai.google.dev/c/antigravity/64). A Gemini API key (`gemini-api-key`) is
the path Google recommends for using Gemini directly from third-party agents.

## How it works

The plugin runs inside OpenCode and talks to `agy acp`, a subprocess on your machine, over stdio with JSON-RPC. On a
turn, OpenCode calls `doStream` with your new message and variant; the plugin starts `agy acp` if needed, opens or
resumes the session (`session/new` or `session/resume`), applies model and thinking options (`set_config_option`), and
sends `session/prompt`. While `agy` runs its own agent loop against Google Antigravity, `session/update` notifications
stream thoughts, text and completed tool calls back to OpenCode; `request_permission` prompts are checked against
OpenCode's permission rules, and any `opencode` MCP tool calls run inside OpenCode over the local Unix socket bridge
before the turn finishes with `stopReason` and token usage.

**Only `agy` talks to Google.** The plugin has no Google or Antigravity URL and makes no network request to them (a
lint rule rejects network modules in `src/`); sign-in, tokens, model calls and telemetry stay inside `agy`, as when you
use it in a terminal or in Zed. The plugin never reads `agy`'s credential files or calls its backend, names itself in
`initialize` (`@josegalre/opencode-plugin-antigravity-acp`) rather than posing as another editor, and starts `agy` as
`agy acp --disable-telemetry`. The plugin sends your new message and any opted-in `continue`. OpenCode's system
prompt, earlier turns and the summary it replays after a compaction stay in OpenCode.

**Lifecycle.** On its first start the plugin asks `agy` for its models, which opens and closes an ACP session without
prompting; the list is saved. Later starts launch nothing: `agy` starts with the first Antigravity turn, and the session
that turn opens refreshes the list. One `agy` process serves every project the OpenCode server has open; it closes
after `idleTimeout` (10 minutes by default) with no active turns, or when the last project closes, and reopens
conversations with `session/resume` on the next turn. While it runs, a conversation with no turn for `idleTimeout` is
closed on its own, which also stops its `opencode` MCP server, and one you delete in OpenCode is closed at once. Each
model's context window is taken from what `agy` reports during a turn and saved with the list.

## Limits and roadmap

- **Plans, modes and slash commands** that `agy` sends are not shown yet.
- **File access and terminals** stay with `agy`. [Questions](#opencodes-tools-in-antigravity) use ACP forms in a
  session; the plugin does not handle URL elicitation or requests outside a session.
- **Output limit is an assumption** (65,536 tokens): `agy` does not report it. The context window is assumed to be
  1,048,576 tokens only until a model has run a turn; then the window `agy` reports is used.

## Development

```bash
pnpm install       # also points git at the hooks in .vite-hooks/
pnpm ready         # format check, lint, type check and tests with coverage
pnpm build         # dist/index.js, dependencies included
pnpm smoke         # lists models and their thinking levels from your real `agy` without spending quota
pnpm release       # publishes the version to the configured release server (see docs/releasing.md)
```

The toolchain is [Vite+](https://viteplus.dev): formatting (Oxfmt), linting with type-aware rules (Oxlint), the type
check (tsrs, the Rust port of the TypeScript 7 compiler, so there is no `typescript` package), tests (Vitest) and git
hooks. Tests run against an ACP server that stands in for `agy` (`tests/fixtures/fake-agy.ts`), so they need neither
`agy` nor a network.

Further reading: [AGENTS.md](AGENTS.md) for the rules and code conventions,
[`docs/tools-bridge.md`](docs/tools-bridge.md) for the tools bridge's design,
[`docs/verified-facts.md`](docs/verified-facts.md) for what was checked against the real `agy` and OpenCode, and
[`docs/releasing.md`](docs/releasing.md) for releases and CI.

## License

[MIT](LICENSE). The published file bundles `@agentclientprotocol/sdk` (Apache-2.0), `diff@9.0.0` (BSD-3-Clause)
and `zod` (MIT); their licenses are in its header.
