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

> **Status: early development.** The plugin adds an `antigravity` provider to OpenCode and runs its turns through
> `agy acp`, OpenCode's tools included. It is tested against a stand-in for `agy` inside a real OpenCode 2.4.5, and
> with the real `agy` 1.5.25 and `antigravity/gemini-4-neon`.

## How it works

The plugin runs inside OpenCode and talks to `agy acp`, a subprocess on your machine, over stdio with JSON-RPC. Only
`agy` talks to Google. One turn:

```text
You        OpenCode          Plugin (ACP client)      agy acp (subprocess)     Google Antigravity
 |            |                       |                        |                       |
 |-- message ->                       |                        |                       |
 |            |-- doStream ---------->|                        |                       |
 |            |   (session, variant)  |  (starts on 1st turn,  |                       |
 |            |                       |   shared by projects)  |                       |
 |            |                       |-- session/new -------->|  (or session/resume)  |
 |            |                       |-- set_config_option -->|  (model, thought)     |
 |            |                       |-- session/prompt ----->|                       |
 |            |                       |                        |-- model calls ------->|
 |            |                       |                        |  (agy's own sign-in)  |
 |            |                       |  [while agy works]     |                       |
 |            |                       |<-- session/update -----|                       |
 |            |<-- reasoning, text, --|  (thoughts, text,      |                       |
 |            |    completed tools    |   tool calls)          |                       |
 |            |                       |                        |                       |
 |            |                       |  [if agy asks permission]                      |
 |            |                       |<-- request_permission -|                       |
 |            |<-- check rules -------|                        |                       |
 |            |-- allow / deny ------>|                        |                       |
 |            |                       |-- selected option ---->|                       |
 |            |                       |                        |                       |
 |            |                       |<-- stopReason, usage --|                       |
 |            |<-- finish + usage ----|                        |                       |
```

- **A provider in OpenCode.** The plugin lists the Gemini models `agy` offers (every model with `"models": "all"`, see
  [Terms of service](#terms-of-service)) under `antigravity/…`, with `agy`'s
  thinking levels (`low` … `xhigh`) as variants: pick `antigravity/gemini-4-neon#high` like any other model.
- **One ACP session per OpenCode session.** `agy` keeps the conversation; each of your messages is one ACP turn.
  Its thoughts stream as reasoning and its text as the answer.
- **`agy` can use OpenCode's tools.** See [OpenCode's tools in Antigravity](#opencodes-tools-in-antigravity).
- **`agy` runs its own tools.** They appear in OpenCode as completed tool calls. When `agy` asks permission, the
  request goes through OpenCode's [permission rules](https://opencode.ai/docs/permissions/): commands as `shell`,
  edits as `edit`, reads as `read`, searches as `grep`, fetches as `webfetch`, anything else as `antigravity`. Your
  rules decide; with no matching rule OpenCode asks you.
- **Attachments.** Text files and images go in the prompt. PDFs and other files are written to a private temporary
  directory, removed when OpenCode closes, and `agy` reads them from there with its own `read` tool.
- **Skills work; background commands are refused.** Your Antigravity skills and `agy`'s other slash commands
  (`/papita`, `/plan`, `/compact`) run as usual. A message that starts with a command that runs outside your turn
  (`/schedule`, `/goal`, `/teamwork`, `/boost`, `/swarm`, `/chief-of-staff`, `/claude-handoff`) gets an error
  instead; write the request without the leading command.
- **No automatic retries.** When a turn fails, OpenCode does not send it to `agy` again on its own.
- **Titles stay local; compaction belongs to `agy`.** Titles come from your first message. `agy` keeps the
  conversation's context and compacts it on its own near its threshold. When you compact an OpenCode session
  yourself, the plugin runs `agy`'s `/compact` on its session, which spends one turn of quota; when OpenCode compacts
  on its own, the plugin records a note and leaves the context to `agy`. The summary OpenCode replays after a
  compaction is not sent to `agy`.

**Only `agy` talks to Google.** The plugin has no Google or Antigravity URL and makes no network request to them (a
lint rule rejects network modules in `src/`); sign-in, tokens, model calls and telemetry stay inside `agy`, as when
you use it in a terminal or in Zed. The plugin never reads `agy`'s credential files or calls its backend, names
itself in `initialize` (`@josegalre/opencode-plugin-antigravity-acp`) rather than posing as another editor, and starts
`agy` as `agy acp --disable-telemetry`.

## OpenCode's tools in Antigravity

`agy` gets the tools OpenCode offers in your session (skills, questions, subagents, Code Mode's `execute`, tools of
other plugins and MCP servers) as an MCP server named `opencode`; the model sees them as `mcp_opencode_<tool>`.
Tools `agy` has its own of are not passed: `read`, `write`, `edit`, `patch`, `glob`, `grep`, `shell`, `bash`,
`webfetch` and `websearch`.

`agy` keeps the conversation and decides when to call a tool. When it calls one, the plugin hands the call to
OpenCode, which runs it like any of its own tool calls: under your
[permission rules](https://opencode.ai/docs/permissions/), shown in OpenCode's UI. The result goes back to `agy`, and
the same turn goes on. `agy`'s own permission prompt for these calls is answered by the plugin, since OpenCode checks
the call itself.

`agy` starts that server as `node <plugin file> --antigravity-acp-bridge …`, so Node.js must be on your `PATH`. Turn
it off with the `tools` option (`"tools": false`): `agy` then gets no MCP server from the plugin.

The plugin tells `agy` about these tools in two places, built from the tools themselves:

1. **A short note at the end of `agy`'s system prompt**, sent once per conversation (`agy` keeps it, never with your
   messages). It is the same fixed text for every conversation: these tools belong to OpenCode, the editor you talk
   through; prefer them only where `agy` has no equivalent of its own; use agents only when you ask for one; create no
   schedules, automations or other background runs; and ask in plain text when a short answer will do (see the
   3-minute limit below).
2. **The Code Mode catalog, in `execute`'s description**, when Code Mode's `execute` is among the tools: one line per
   group of tools its code can reach (`- mdn_mozilla: get-compat, get-doc, search`), and how to find the rest with
   `await search("<words>")`. `agy` can learn of those tools only here. The catalog is read from OpenCode each time a
   conversation starts or resumes, so tools added since show up.

Neither part carries anything of OpenCode's system prompt, your instructions or the conversation. Together they cost
a few hundred tokens per model call (Gemini caches them); the catalog is capped by `catalogLimit` (4,096 characters,
about 1,000 tokens, by default), over which it drops descriptions first, then whole groups. `toolsPrompt` replaces the
note with your own text (the catalog stays) or turns both off (`false`). [`docs/tools-bridge.md`](docs/tools-bridge.md)
has the details.

**Leaving tools out.** The plugin names no other plugin's tools. Two generic ways keep a tool away from `agy`:

- The `excludeTools` option: patterns matched against a tool's whole name or its Code Mode namespace, `*` standing for
  any run of characters (`"excludeTools": ["review_*", "mdn_mozilla"]`). A matched tool leaves both the `opencode`
  MCP server and the Code Mode catalog.
- From another plugin, OpenCode's own session `context` hook scoped to this provider removes tools before they reach
  any Antigravity request; a plugin can keep its own tools away from Antigravity this way:
  `context.session.hook('context', (event) => { delete event.tools['some_tool']; }, { providerID: 'antigravity' })`.
  It covers the tools OpenCode offers directly, not those inside Code Mode's `execute`.

**The 3-minute limit.** `agy` stops waiting for an MCP tool after 3 minutes. A tool OpenCode takes longer to answer
(a question you have not answered yet, a subagent, a permission prompt) **ends the Antigravity turn**: the plugin
cancels it, and what `agy` had said shows when the tool finishes. Send a new message to go on. The limit cannot be
changed for the server the plugin passes.

Adding the bridge to Antigravity's own MCP configuration (`~/.gemini/config/mcp_config.json`, where
`timeoutSeconds: -1` lifts the limit) is **not supported yet**: the bridge reaches OpenCode through a socket and a
secret token that change with every `agy` process. Started from that file, the server offers no tools.

Other details:

- `agy` reads the tool list when a conversation first reaches it. A conversation whose first message offered no
  tool to pass gets none until `agy` restarts; a tool removed later is refused when `agy` calls it.
- If the bridge cannot start, the plugin logs it and runs `agy` without OpenCode's tools.

## Terms of service

**Read this before using it with a subscription.** Google updated Antigravity's
[terms](https://antigravity.google/terms) on 2026-11-30. §6 now permits running the unmodified harness through its
supported interfaces: wrapping it with a third-party interface over ACP, calling it as a tool or subagent, running it
headless, and configuring it through "custom agents, MCP servers, skills, rules, hooks, plugins, or supported prompt
extensions". It still forbids using Antigravity's credentials (OAuth tokens) in third-party software, modifying or
bypassing the runtime, using the harness as a raw model proxy for an external agent loop or inference backend, and
sharing entitlements. A violation now suspends your Antigravity access, with an appeal path, and does not touch the
rest of your Google account. Google's Antigravity team summarized it as: do not modify the harness, use ACP or
`agy -p`, do not use internal APIs, and do not pool accounts. Users still report suspensions after the change; Google
said it would fix false positives.

The plugin keeps to that description:

- It is an ACP client of the unmodified `agy acp`, and never touches `agy`'s credentials or backend.
- `agy` keeps the agent loop: it runs its own tools, and OpenCode's tools reach it only as an MCP server that `agy`
  calls when it decides to. The note on those tools goes through `agy`'s own system prompt extension.
- Only your own interactive turns go to `agy`: titles and automatic compaction never reach it (a compaction you ask
  for runs `agy`'s `/compact`), and subagents and background generation with an `antigravity` model are refused.
  Scheduled or automated runs cannot be told apart from yours: do not point them at an `antigravity` model.

**Models.** By default the plugin offers only Gemini models, although `agy` lists Claude too. A
[reply on Google's forum](https://discuss.ai.google.dev/t/conflicting-guidance-on-using-t3-code-with-personal-google-ai-subscriptions/197131)
(2026-11-02) called an ACP client with "the Gemini models in your plan" compliant and reserved the others for Google's
own surfaces. The new terms do not restrict models by interface: §8 only says that choosing a third-party model binds
you to that model's terms ([Anthropic's commercial terms](https://www.anthropic.com/legal/commercial-terms) for
Claude). They neither repeat nor withdraw the forum reply, so other models are a gray area. `"models": "all"` lists and
runs every model `agy` offers; you take that risk on yourself.

None of this is a guarantee: the decision is Google's, and the risk is yours. Questions go to
[Google's Antigravity forum](https://discuss.ai.google.dev/c/antigravity/64). A Gemini API key (`gemini-api-key`) is
the path Google recommends for using Gemini directly from third-party agents.

## Requirements

- [Antigravity CLI](https://antigravity.google/docs/install?tab=cli) 1.5.0 or later, which has `agy acp`. Check with
  `agy acp --help`.
- Signed in once: run `agy` interactively, or `agy acp --login` (works over SSH).
- OpenCode 2.4 or later.
- Node.js 26.13.1 or later on your `PATH` when OpenCode runs, for [OpenCode's tools in
  Antigravity](#opencodes-tools-in-antigravity) (`agy` starts the bridge as `node`), and pnpm 12.16.1 or later, to
  build.

## Install

**From npm.** Add it to OpenCode's global configuration:

```bash
opencode plugin add @josegalre/opencode-plugin-antigravity-acp
```

Or list it in `plugins` in your `opencode.json(c)`, with options if you need them (see below), as
`"package": "@josegalre/opencode-plugin-antigravity-acp"`.

**From a release.** Download `opencode-plugin-antigravity-acp-<version>.js` from the repository's releases and put
it in `~/.config/opencode/plugins/`. OpenCode loads it on its own, with the default options.

**From source.** Build the plugin, then list the repository's folder in `plugins` the same way:

```bash
pnpm install && pnpm build
```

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

### Options

Every option is optional.

| Option         | Default    | What it does                                                                                                 |
| -------------- | ---------- | ------------------------------------------------------------------------------------------------------------ |
| `command`      | `"agy"`    | The Antigravity CLI, from your `PATH` or an absolute path                                                    |
| `args`         | `[]`       | Extra `agy acp` flags, such as `"--sandbox"`                                                                 |
| `autoCompact`  | `agy`'s    | When `agy` compacts on its own: `700000`, `"800K"`, `"0.5M"` or `"80%"`                                      |
| `idleTimeout`  | `"10m"`    | Close `agy`, and each conversation in it, after this long with no turns (`"30s"`, `"1h"`); `0` keeps them    |
| `tools`        | `true`     | Pass OpenCode's tools to `agy` as the `opencode` MCP server                                                  |
| `toolsPrompt`  | `true`     | The note on those tools in `agy`'s system prompt and the Code Mode catalog; your own text, or `false`        |
| `catalogLimit` | `4096`     | The most characters of the Code Mode catalog                                                                 |
| `excludeTools` | `[]`       | Tools never passed to `agy`, by name or Code Mode namespace (`"review_*"`, `"mdn_mozilla"`)                  |
| `models`       | `"gemini"` | `"all"` also lists Claude and any other model `agy` offers; read [Terms of service](#terms-of-service) first |

**More than one copy.** When the plugin is installed twice (a file in `~/.config/opencode/plugins/` and an entry in a
config, or a copy that another app hands OpenCode), OpenCode runs only one: an entry in your global
`~/.config/opencode/opencode.json` or a file in the global plugins folder wins over one passed through
`OPENCODE_CONFIG`, which wins over a project's `opencode.json`. A file dropped in the plugins folder cannot take
options; list the plugin in your global config to set them.

`dist/index.js` holds everything the plugin needs, so the folder works without `node_modules`. On its first start the
plugin asks `agy` for its models, which opens and closes an ACP session without prompting; the list is saved. Later
starts launch nothing: `agy` starts with the first Antigravity turn, and the session that turn opens refreshes the
list. One `agy` process serves every project the OpenCode server has open; it closes automatically after `idleTimeout`
(10 minutes by default) with no active turns, or when the last project closes, and reopens conversations with
`session/resume` on the next turn. While it runs, a conversation with no turn for `idleTimeout` is closed on its own,
which also stops its `opencode` MCP server, and one you delete in OpenCode is closed at once. Each model's context
window is taken from what `agy` reports during a turn and saved with the list.

## Development

```bash
pnpm install       # also points git at the hooks in .vite-hooks/
pnpm ready         # format check, lint, type check and tests
pnpm build         # dist/index.js, dependencies included
pnpm smoke         # talks to your real `agy` without prompting: no quota spent
pnpm release       # publishes the version on Gitea (see AGENTS.md)
```

| Script                        | What it runs                                            |
| ----------------------------- | ------------------------------------------------------- |
| `test`                        | `vp test` (Vitest)                                      |
| `lint:check` / `lint:fix`     | `vp lint`: Oxlint with type-aware rules and type check  |
| `format:check` / `format:fix` | `vp format`: Oxfmt                                      |
| `build`                       | `vp pack`: one self-contained ESM file                  |
| `smoke`                       | `scripts/smoke-agy.ts --session` against the real `agy` |

The toolchain is [Vite+](https://viteplus.dev): formatting, linting, the type check (tsrs, the Rust port of the
TypeScript 7 compiler, so there is no `typescript` package), tests and git hooks. Conventions for code and comments
are in [AGENTS.md](AGENTS.md); the tools bridge's design is in [`docs/tools-bridge.md`](docs/tools-bridge.md), and
what was checked against the real `agy` and OpenCode in [`docs/verified-facts.md`](docs/verified-facts.md).

Tests run against an ACP server that stands in for `agy` (`tests/fixtures/fake-agy.ts`), so they need neither `agy`
nor a network.

## Limits and roadmap

- **Plans, modes and slash commands** that `agy` sends are not shown yet.
- **File access, terminals and questions** (ACP elicitation) are left to `agy`; serving them from OpenCode would put
  its diffs and prompts in OpenCode's UI.
- **Output limit is an assumption** (65,536 tokens): `agy` does not report it. The context window is assumed to be
  1,048,576 tokens only until a model has run a turn; then the window `agy` reports is used.

## License

[MIT](LICENSE). The published file bundles `@agentclientprotocol/sdk` (Apache-2.0) and `zod` (MIT); their licenses
are in its header.
