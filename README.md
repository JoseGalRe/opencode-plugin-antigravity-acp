# opencode-plugin-antigravity-acp

[![release](https://img.shields.io/github/v/release/JoseGalRe/opencode-plugin-antigravity-acp?label=release)](https://github.com/JoseGalRe/opencode-plugin-antigravity-acp/releases/latest)
[![npm](https://img.shields.io/npm/v/@josegalre/opencode-plugin-antigravity-acp?label=npm)](https://www.npmjs.com/package/@josegalre/opencode-plugin-antigravity-acp)
[![tests](https://img.shields.io/github/actions/workflow/status/JoseGalRe/opencode-plugin-antigravity-acp/publish.yml?label=tests)](https://github.com/JoseGalRe/opencode-plugin-antigravity-acp/actions/workflows/publish.yml)
[![coverage](https://img.shields.io/badge/coverage-100%25-brightgreen)](https://github.com/JoseGalRe/opencode-plugin-antigravity-acp/actions/workflows/publish.yml)
[![license](https://img.shields.io/github/license/JoseGalRe/opencode-plugin-antigravity-acp)](LICENSE)

Use your Google Antigravity subscription in [OpenCode](https://opencode.ai). Pick a Gemini model, chat with
the Antigravity agent, review tool calls and check your quota without leaving OpenCode.

The plugin starts the official `agy acp` server on your machine. **Only `agy` handles your credentials and
connects to Google.** It keeps the conversation and decides which tools to call.

> [!IMPORTANT]
> Read the [terms of service](#terms-of-service) before using a subscription. This independent community project
> is in early development. Google does not sponsor or endorse it. Antigravity and Gemini are trademarks of Google LLC.

[How it works](#how-it-works) · [Requirements](#requirements) · [Install](#install) · [Options](#options) ·
[Subagents](#delegating-to-subagents) · [Sessions](#what-you-get) · [Tools](#opencodes-tools-in-antigravity) · [Quota](#your-quota) ·
[Limits](#limits-and-roadmap) · [Development](#development)

## How it works

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/architecture-light.svg" />
    <img src="docs/assets/architecture-dark.svg" width="100%" alt="OpenCode and the plugin communicate locally with agy acp over stdio and a Unix socket or Windows named pipe. Only agy connects to Google Antigravity." />
  </picture>
</p>

1. The plugin starts `agy acp --disable-telemetry` and identifies itself by its package name. It speaks
   [Agent Client Protocol](https://agentclientprotocol.com/) over JSON-RPC on standard input and output.
2. For each turn, the plugin opens or resumes the conversation, applies the model and thinking level, and
   sends your new input. OpenCode's system prompt, earlier turns and compaction summaries stay in OpenCode.
3. `agy` streams reasoning, text and tool calls. The plugin forwards permission requests to OpenCode and
   connects shared tools through a local Unix socket or Windows named pipe. The turn ends with a stop reason and token usage.

<details>
<summary>Model discovery and process lifetime</summary>

On first use, the plugin opens a session without prompting to discover models. It saves the catalog so later
starts can wait for the first Antigravity turn. That turn refreshes the catalog. The plugin learns each
model's context window as you use it.

One `agy` process serves all projects on an OpenCode server. By default, an idle conversation and its MCP
server close after 10 minutes. Deleting the session closes them immediately. The process exits after
`idleTimeout` with no active turns or when the last project closes. The next turn resumes the conversation.

</details>

## Requirements

- **[Antigravity CLI](https://antigravity.google/docs/install?tab=cli) 1.5.0+** with `agy acp`. We recommend
  **1.6.6+** for fixes to questions, compaction and quota reporting. Use at least 1.6.0 for forks after
  configuration changes. See the
  [Antigravity CLI changelog](https://raw.githubusercontent.com/google-antigravity/antigravity-cli/refs/heads/main/CHANGELOG.md).
- **OpenCode 2.4+**.
- **Node.js 26.13.1+** on OpenCode's `PATH` to share [OpenCode tools](#opencodes-tools-in-antigravity) with `agy`.

## Install

**1. Sign in to Antigravity** on the machine running OpenCode. Skip this step if you're already signed in.

```bash
agy login
agy login --status
```

`agy login` requires 1.5.28+ and prompts for a code over SSH. On earlier versions, run `agy` interactively
or use `agy acp --login`. To sign out, run `agy logout`.

**2. Install the plugin** in your global OpenCode configuration:

```bash
opencode plugin add @josegalre/opencode-plugin-antigravity-acp
```

**3. Choose a model** under `antigravity` in OpenCode and send a message. If the model offers thinking levels,
pick a variant such as `antigravity/gemini-4-neon#high`. Run `/agy-usage` in the terminal UI to check your quota.

<details>
<summary>Install from a release or from source</summary>

- **Single file:** download `opencode-plugin-antigravity-acp-<version>.js` from
  [Releases](https://github.com/JoseGalRe/opencode-plugin-antigravity-acp/releases/latest) and place it in
  `~/.config/opencode/plugins/`. This loads the server with default options. For the quota UI, use npm or source.
- **Source:** run `pnpm install && pnpm build` with pnpm 12.16.1+. Use the repository's absolute path as
  `package` in the [configuration example](#options). The built server runs without `node_modules`.

If you install multiple copies, OpenCode runs one. The global config or global plugins folder takes precedence
over `OPENCODE_CONFIG`, which takes precedence over the project's `opencode.json`. Use the global config to set options.

</details>

## Options

The defaults work without configuration. To customize the plugin, use a single entry in your `opencode.json(c)`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "@josegalre/opencode-plugin-antigravity-acp",
      "options": {
        "idleTimeout": "30m",
        "excludeTools": ["review_*", "mdn_mozilla"]
      }
    }
  ]
}
```

### Models and sessions

| Option           | Default     | What it controls                                                                              |
| ---------------- | ----------- | --------------------------------------------------------------------------------------------- |
| `models`         | `"gemini"`  | `"all"` enables every model `agy` offers. [Read the terms first](#terms-of-service).          |
| `allowSubagents` | `false`     | [Delegate tasks](#delegating-to-subagents) to `agy` in child sessions.                        |
| `autoRetry`      | `false`     | [Send `continue` once](#recovering-from-a-404) after a specific 404 warning.                  |
| `autoCompact`    | `agy`'s own | Compaction threshold: `700000`, `"800K"`, `"0.5M"` or `"80%"`.                                |
| `idleTimeout`    | `"10m"`     | Close idle conversations and processes after `"30s"`, `"1h"`, etc. Use `0` to keep them open. |
| `sidebar`        | `"session"` | Show [quota](#your-quota) in sessions that used Antigravity, `"always"` or `"off"`.           |
| `command`        | `"agy"`     | CLI executable on your `PATH` or an absolute path.                                            |
| `args`           | `[]`        | Extra `agy acp` flags, for example `["--sandbox"]`.                                           |

### Tools and instructions

| Option            | Default     | What it controls                                                                         |
| ----------------- | ----------- | ---------------------------------------------------------------------------------------- |
| `tools`           | `true`      | Share [OpenCode tools](#opencodes-tools-in-antigravity) with `agy` over MCP.             |
| `excludeTools`    | `[]`        | Exclude tool names or Code Mode namespaces. `*` matches any sequence of characters.      |
| `toolsPromptMode` | `"default"` | [Tool guidance](#custom-instructions): `"default"`, `"append"`, `"override"` or `"off"`. |
| `toolsPromptText` | —           | Instructions for `"append"` or `"override"`.                                             |
| `catalogLimit`    | `4096`      | Character budget for each catalog (Code Mode and skill IDs).                             |
| `toolsPrompt`     | `true`      | Legacy boolean or replacement text. Ignored when `toolsPromptMode` is set.               |

### Delegating to subagents

Set `"allowSubagents": true` in `options` to let an OpenCode agent delegate a task to an `antigravity` model.
Each child session gets its own ACP conversation and **spends your Antigravity quota**. `agy` decides which
tools to call. OpenCode's `subagent` tool stays private to OpenCode.

`agy` can also launch its own subagents independently of `allowSubagents`. Since 1.6.4, the default nesting
limit for these native subagents in local sessions is five levels.

Keep scheduled and automated runs off `antigravity` models. The plugin drops messages OpenCode marks as
automations, including in child sessions and after automatic compaction. It also skips context that other plugins
add through OpenCode's `experimental.step` hook. Unmarked runs delivered through the inbox can look like your own input.

### Recovering from a 404

By default, the plugin reports errors and preserves any partial answer. OpenCode's retries stay off.
Set `"autoRetry": true` to allow one visible, cancellable `continue` in the same conversation when `agy`
ends a turn with this exact standalone warning:

```text
⚠ NOT_FOUND (code 404): Requested entity was not found.
```

`continue` is a new message. It can spend quota, reuse stale results or repeat work. A 404 can be permanent.
The plugin skips recovery after cancellation, permission refusal or a failed tool call. It never retries a second
failure, a quota error (429) or another warning. A warning quoted from your prompt does not trigger recovery.

### Custom instructions

To add guidance to the default tool instructions, put these fields in `options`:

```json
{
  "toolsPromptMode": "append",
  "toolsPromptText": "Prefer pnpm for package management. Reply in Spanish."
}
```

**Start a new conversation after changing these settings.** `agy` keeps the original instructions on resume.

- `default` uses the plugin's note and ignores `toolsPromptText`.
- `append` adds your text after the note. `override` replaces the note. Both require nonblank text and keep
  `agy`'s own system instructions and both catalogs.
- `off` omits the note and both catalogs. Use `"tools": false` to disable sharing too.

The note requires an active tools bridge and support for system prompt extensions in `agy`. Without an explicit
mode, `toolsPrompt` accepts `true` (default), `false` or blank text (off), or a string (replacement).

> [!WARNING]
> Never include secrets. The plugin does not review your instructions. You are responsible for their effects,
> including data loss, quota use, violations of applicable terms and account restrictions.

## What you get

Each OpenCode session has its own `agy` conversation. Reasoning and answers stream into OpenCode.
The plugin uses your first message for the title and keeps titles local.

### Models and thinking levels

The provider lists Gemini models by default. In our `agy` 1.6.6 check, Carbon offered up to `high`, Neon,
Helium and Hydrogen offered up to `xhigh`, and the Orchestrator models had no level selector.
Availability depends on your account. Older servers may offer session-wide levels.
The plugin checks your selection against the live model and keeps its current level if a saved choice is unavailable.

### Attachments

| File                                                   | How it reaches `agy`                                                       |
| ------------------------------------------------------ | -------------------------------------------------------------------------- |
| Text and images                                        | Included in your prompt.                                                   |
| PDFs up to 20 MB                                       | Included with `agy` 1.5.27+.                                               |
| Audio and video up to 20 MB                            | Included directly or recovered from your stored OpenCode message.          |
| Larger files, other formats and PDFs on older versions | `agy` reads a private temporary file. OpenCode cleanup removes it on exit. |

`agy` validates the file. If your client sends only a note about a saved copy, the plugin cannot recover the media.

### Forks, rewind and compaction

- **Fork a whole session** with `agy` 1.5.23+ to continue the conversation in a separate copy.
- **Fork between turns** with `agy` 1.5.28+ to keep the conversation up to the last retained answer.
  A cut inside a turn, a missing turn reference or an unsupported version starts a fresh conversation.
- **Rewind:** after OpenCode commits a revert, the next turn forks at the last retained answer with a turn
  reference. The cut survives a restart. Without a safe cut, the next turn starts fresh.
- **Compact manually:** the plugin runs `agy`'s `/compact`, which costs one turn. `agy` also compacts at its own
  threshold. When OpenCode compacts automatically, the plugin keeps the triggering user message and leaves
  context management to `agy`.

### Skills and commands

Antigravity skills and commands such as `/plan` and `/compact` work in your turn. The plugin refuses commands
that start background work: `/schedule`, `/goal`, `/teamwork`, `/boost`, `/swarm`, `/chief-of-staff` and
`/claude-handoff`. Send the request without the leading command.

## OpenCode's tools in Antigravity

`agy` runs its own tools. OpenCode shows commands, writes and task updates as `shell`, `write` and `todowrite`.
Expand `antigravity.read` or `antigravity.edit` to inspect lines and replacements. Edits include a unified patch
when `agy` supplies both versions and the change fits the preview. Other calls keep their ACP names.

### Permissions

When `agy` asks for permission, [OpenCode's rules](https://opencode.ai/docs/permissions/) apply: `shell` for
commands, `edit` for changes, `read` for reads, `grep` for searches, `webfetch` for fetches and `antigravity`
for anything else. OpenCode asks you if no rule matches.

The plugin answers for the current call only. It cancels requests that offer only permanent decisions.
Permissions already saved in `agy` can take effect before it asks OpenCode.
Since 1.6.6, `agy` also recognizes local workspaces opened through symlinks or Windows junctions. In
`accept-edits` and `auto` modes it can approve writes inside those workspaces without prompting OpenCode.
Protected paths, explicit ask rules, `force_ask` hooks and `strict` mode still apply.

### Sharing and excluding tools

By default, `agy` can call OpenCode skills, questions, Code Mode's `execute`, plugin tools and MCP tools through
the `opencode` MCP server. OpenCode checks permissions, runs the tool and returns the result to the same ACP turn.

- Disable all sharing with `"tools": false`.
- Exclude a tool or Code Mode namespace with `"excludeTools": ["review_*", "mdn_mozilla"]`. Matches disappear
  from both the server and the catalog.
- The plugin always excludes `read`, `write`, `edit`, `patch`, `glob`, `grep`, `shell`, `bash`, `subagent`,
  `webfetch` and `websearch`. `agy` has its own equivalents.

<details>
<summary>Tool discovery, default instructions and plugin hooks</summary>

`agy` sees shared tools as `mcp_opencode_<tool>`. The bridge sorts names and skips empty names, `.` and `..`,
path separators and control characters. If the bridge fails to start, the plugin logs the failure and `agy`
continues with its own tools. If the first message offered no shared tools, restart `agy` to make them available.
The bridge refuses calls to tools removed later.

The default note asks `agy` to discover tools through Code Mode, favor specialized editor tools, use private
forms for secrets and visual previews for choices, and use a workspace index for repeated lookups. It also asks
`agy` to respect denials and cancellations, use agents only on request, avoid background runs and ask questions
with `ask_question`. See [Custom instructions](#custom-instructions) to change the note.

When `execute` is available, its description lists tool groups and explains how to find more with
`await search("<words>")`. The plugin refreshes the catalog on start and resume. To fit `catalogLimit`,
it drops descriptions first, then whole groups.

When `skill` is shared, its description lists registered skill IDs from OpenCode's session guidance, up to
`catalogLimit`. Skills marked for manual invocation stay out of the list. The catalog contains no file paths,
descriptions or skill contents. If guidance is missing or a system update may have made it stale on resume,
the tool keeps its original description.
Start a new session to refresh the list after changing skills or permissions.

Another plugin can remove directly exposed tools with a provider-scoped `context` hook. This leaves tools
inside `execute` unchanged:

```ts
context.session.hook(
  'context',
  (event) => {
    delete event.tools['some_tool'];
  },
  { providerID: 'antigravity' },
);
```

See [Tools bridge](docs/tools-bridge.md) for the protocol and default guidance.

</details>

### Questions

With `agy` 1.5.29+ and OpenCode's `question` tool enabled, `ask_question` opens an OpenCode form. Otherwise,
or if the form is unsupported, `agy` asks in chat. Defaults are hints. Skipping all questions declines the form;
dismissing it, omitting a required answer or giving an invalid answer cancels it. Keep secrets out of questions.

### Timeouts and failures

**An MCP call that takes longer than 3 minutes ends the Antigravity turn.** This includes time spent waiting
for permissions or a direct call to `question`. When the tool finishes, OpenCode shows the partial answer, tool
name and wait time. Send a new message to continue. ACP question forms use a separate one-hour limit.

The bridge's MCP timeout is fixed. Adding it to `~/.gemini/config/mcp_config.json` is unsupported because
the socket and token change with each process. If `agy`'s own tools still run 15 seconds after the first shared
call in a step, OpenCode shows them as running. Only `agy` receives their eventual results.

For denied calls, check the tool result for OpenCode's reason. `agy` may report only “user denied.”

## Your quota

Run **`/agy-usage`** or choose **Antigravity usage** in the command palette. The terminal UI shows the current
session's context when available, then usage and reset times for the 5-hour and weekly windows. Gemini appears
first, followed by **Others**. Unknown limits appear as unavailable.

The **Antigravity** sidebar updates after each turn in sessions that use the provider. It stays hidden when
`agy` reports no quota, including when signed out or using an API key. **Antigravity: toggle sidebar** overrides
the `sidebar` option across restarts. The quota UI ships with npm and source installations.

<details>
<summary>Read quota through the OpenCode RPC</summary>

Send `POST /api/rpc/antigravity/usage?location[directory]=<project>` with `{"input": {}}`. The plugin reads
`agy usage` after each turn and caches the result for one minute. The read costs no quota. Account updates
arrive as `rpc.antigravity.updated`. A missing `remaining` means the share left is unknown.

- Send `{"input": {"refresh": true}}` to bypass the cache.
- Include `"sessionID": "ses_…"` in `input` to request a snapshot of an open, idle session that supports `/usage`.
  The response adds `session` with `used`, `size` and `total` token counts when available. These counts stay
  out of the shared cache and events. If the snapshot fails, the account figures remain available.

</details>

## Terms of service

Google's [Antigravity terms](https://antigravity.google/terms) (2026-11-30, §6) permit third-party interfaces
over ACP, delegation to the unmodified agent, headless use and supported extensions. [Google support](https://discuss.ai.google.dev/t/210892/2)
confirmed the supported interfaces. **That guidance does not guarantee compliance for this plugin.** Only Google
can determine compliance. A violation may suspend Antigravity access, with an appeal path, without affecting the
rest of your Google account.

The terms prohibit using Antigravity OAuth credentials in third-party software, modifying or bypassing the
runtime, using it as a raw model proxy for an external agent loop or inference backend, and sharing entitlements.

The plugin uses the official CLI. `agy` owns the agent loop and calls OpenCode tools over MCP. Background
generation stays disabled. [Subagent delegation](#delegating-to-subagents) and [404 recovery](#recovering-from-a-404)
each require explicit opt-in. See [how we interpret the terms](docs/terms.md).

**Gemini is the default.** A [Google forum reply](https://discuss.ai.google.dev/t/conflicting-guidance-on-using-t3-code-with-personal-google-ai-subscriptions/197131)
(2026-11-02) described ACP use with “the Gemini models in your plan” as compliant and reserved other models for
Google's own interfaces. The [ACP guide](https://antigravity.google/docs/ide/extensions/acp/) says clients receive
the models available to the account. It leaves the earlier guidance unresolved.

`"models": "all"` enables every model `agy` offers **at your own risk**. Under §8, third-party terms also apply,
including [Anthropic's commercial terms](https://www.anthropic.com/legal/commercial-terms) for Claude.
For direct Gemini use in third-party agents, Google recommends `gemini-api-key`. Ask questions on
[Google's Antigravity forum](https://discuss.ai.google.dev/c/antigravity/64).

## Limits and roadmap

- OpenCode does not yet display the plans, modes and slash commands `agy` advertises.
- `agy` handles files and terminals. [Questions](#questions) support in-session ACP forms only.
- `agy` does not report an output limit. The plugin assumes 65,536 tokens and uses a provisional context
  window of 1,048,576 tokens until the model reports its own.

## Development

```bash
pnpm install       # install dependencies and configure Git hooks
pnpm ready         # check formatting, lint, types and test coverage
pnpm build         # build dist/index.js and dist/tui.js
pnpm smoke         # list models and thinking levels with your local agy, without spending quota
```

[Vite+](https://viteplus.dev) runs the checks. Tests use a local ACP server (`tests/fixtures/fake-agy.ts`)
and need neither `agy` nor network access.

[Contributing conventions](AGENTS.md) · [Tools bridge](docs/tools-bridge.md) ·
[Verified CLI and OpenCode behavior](docs/verified-facts.md) · [Releases and CI](docs/releasing.md)

## License

[MIT](LICENSE). The server bundle includes `@agentclientprotocol/sdk` (Apache-2.0), `diff@9.0.0` (BSD-3-Clause)
and `zod` (MIT). Its header contains their licenses.
