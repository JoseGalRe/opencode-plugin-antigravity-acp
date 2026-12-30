# opencode-plugin-antigravity-acp

An OpenCode plugin that uses a Google Antigravity subscription through `agy acp`, the official Agent Client Protocol
(ACP) server of Antigravity CLI. The plugin is an ACP **client**, like Zed: it starts `agy acp` as a subprocess and
speaks JSON-RPC over its stdio.

## Read when

- **`docs/tools-bridge.md`**: before changing `src/mcp/`, `src/opencode/turn-runner/`, `src/opencode/tools/`, or how
  `src/agy/runtime/` opens sessions. How OpenCode's tools reach `agy`, park and resume, and what `agy` is told.
- **`docs/verified-facts.md`**: before relying on how `agy` or OpenCode behaves (a protocol detail, a hook, a limit).
  Add what you verify by running them, with the version and date.
- **`docs/terms.md`**: before changing a rule in "Terms of service" below, or when Google's terms change.
- **`docs/releasing.md`**: before a release or a change under `.github/workflows/`.

## Boundaries that do not move

- The plugin never contacts Google or Antigravity itself; `agy` makes every request to them. The lint rule
  `eslint/no-restricted-imports` in `vite.config.ts` rejects network modules (`http`, `https`, `http2`, `dgram`,
  `tls`, `undici`) everywhere, and `net` outside `src/mcp/bridge/` and `src/mcp/server/`. Those modules use only
  the tools bridge's local IPC endpoint: a Unix socket or a Windows named pipe (`\\.\pipe\`). Never open a TCP port.
- `mcpServers` holds at most the tools bridge (`opencode`); every other ACP call passes `[]`.
- `agy`'s credentials stay `agy`'s, and its backend (Cloud Code) is reached only through `agy`. Sign-in goes through
  ACP `authenticate`, `agy login` or `agy acp --login`.
- `clientInfo` names this plugin (`CLIENT_INFO` in `src/acp/client/client.types.ts`), never another editor. The one
  other editor's key the plugin sends is `_meta.jetbrains.air.fork` on `session/fork`, the only place `agy` 1.5.28
  reads a fork's cut; it is a request field, not an identity.
- `--cloud_code_endpoint` stays `agy`'s default. Default arguments are `DEFAULT_AGY_ARGS` in
  `src/agy/process/process.ts`.
- Advertise an ACP client capability only once it is implemented (`fs` follows its handlers, `elicitation.form` the
  `elicit` handler; `terminal` is `false`).

## Terms of service

The plugin stays on the allowed side of Antigravity's terms as long as `agy` keeps the agent loop. Why, with dates and
sources: `docs/terms.md`.

- **OpenCode's tools reach `agy` only as the `opencode` MCP server, inside `agy`'s own loop.** `agy` keeps the
  conversation and decides every call; OpenCode runs the tool under its own permissions and hands the result back.
  Send only the user's new input and the opted-in recovery below. OpenCode's conversation and system prompt stay
  local. OpenCode's loop never drives `agy` turn by turn. Tool guidance keeps the work with `agy`. Tools `agy` has
  its own of are not bridged (`AGY_OWN_TOOLS`).
- **For OpenCode only.** The plugin names no other plugin's tools (OpenChamber's or anyone's) in code or tests; what
  such a plugin needs belongs to that plugin. Leaving tools out stays generic: the `excludeTools` option
  (`toolMatcher` in `src/opencode/tools/`), or the other plugin's own session `context` hook scoped to
  `{ providerID: 'antigravity' }`.
- **Gemini models only by default** when signed in with `oauth-personal`. The `models` option (`ModelScope` in
  `src/opencode/models/`) defaults to `gemini`; `all` lists and runs every model `agy` offers, at the user's own risk
  and under that model's terms, and the README says so. The runtime's catalog holds every model; `setup` limits it
  (`limitCatalog`, also for the saved catalog) and `doStream` refuses a model outside the scope, also one named by
  hand in OpenCode's config.
- **Interactive turns by default.** Only `allowSubagents` permits delegated tasks in OpenCode child sessions
  through `agy acp`. OpenCode's background calls (titles, summaries, automatic compaction, scheduled or
  automated runs) are answered locally or refused, since there `agy`
  would be a plain inference backend.
  - A compaction the user asks for (`session.compaction.started` with reason `manual`) runs `agy`'s own `/compact`,
    like typing it in `agy`; any other compaction is answered locally.
  - A message that starts with one of `agy`'s background commands (`BACKGROUND_COMMANDS`: `/schedule`, `/goal`,
    `/teamwork`, `/boost`, `/swarm`, `/chief-of-staff`, `/claude-handoff`) is refused before it reaches `agy`; skills
    and other commands run within the turn and pass.
  - Keep OpenCode's `retry` hook set to `retry: false`. Only [`autoRetry`](README.md#recovering-from-a-404) authorizes one
    literal `continue` in the same session after the reported terminal 404. Keep it off by default. Sending a prompt again
    after `agy` refused it with `-32002` `Session not found` (and the session was resumed) is not a retry: `agy` never
    ran it.
  - Not turns, and allowed: reading the quota with `agy usage --json` (no conversation, no quota spent), and a fork
    continuing the user's own conversation with `session/fork` on that session's next own turn, whole or cut after
    one of its turns.
- **An API key is different.** With `gemini-api-key` the FAQ's recommended path for third-party agents applies; these
  limits are about the subscription sign-in.

## Layout

`src/` has one folder per domain (`acp`, `agy`, `mcp`, `opencode`, `plugin`) and, inside it, one folder per module
holding the module, its `*.types.ts` and its `*.test.ts` (`src/opencode/turn/turn.ts`, `turn.types.ts`,
`turn.test.ts`). A new module gets its own folder the same way; only the build entries, `src/index.ts` and `src/tui.ts`, sit directly in `src/`.

- `src/index.ts`: the build entry. Its default export is the server plugin (`{ id, setup }`), and it exports nothing
  else. Run as the main module with `--antigravity-acp-bridge`, it runs the bridge's MCP server instead.
- `src/tui.ts`: the TUI part's entry, a plain `{ id, setup }` object (types only from `@opencode/plugin/tui`). It reads
  the `antigravity` RPC into the command `antigravity.usage` (`/agy-usage`, a table in the select dialog) and a
  `sidebar.content` section that follows the `updated` event; the option `sidebar` (`SidebarMode`, read by the TUI
  only) and the command `antigravity.sidebar` (stored in the TUI's `storage`) decide when it shows. It builds OpenTUI
  elements without JSX (`createElement`, `insert`, `setProp` from `@opentui/solid`), so the build needs no Solid
  compiler. Rows and texts: `src/opencode/usage-view/`.
- `src/plugin/`: `setup/` registers the `antigravity` provider, its language models (`aisdk` hooks) and the session
  hooks; `options/` reads the plugin options (`AntigravityOptions` documents each one).
- `src/opencode/`: the OpenCode side. `language-model/` (`doStream`), `turn-runner/` (park and resume), `tools/`,
  `prompt/`, `turn/`, `models/`, `sessions/` (resume mapping, forks, stored attachments), `attachments/`,
  `compaction/`, `permission/`, `elicitation/` (`agy`'s forms as OpenCode's `question`), `usage/` (the `antigravity` quota RPC), `ids/`, `ai-sdk/`.
- `src/agy/`: `runtime/` (one `agy acp` process and its sessions), `pool/` (one runtime per OpenCode server),
  `process/` (starts `agy acp`), `usage/` (`agy usage --json`).
- `src/mcp/`: the tools bridge. `bridge/` is the plugin's local IPC endpoint and the wire contract; `server/` is the MCP
  stdio server `agy` starts.
- `src/acp/client/`: the ACP client on the official SDK (`@agentclientprotocol/sdk`).
- `tests/fixtures/`: `fake-agy.ts`, an ACP server shaped like `agy` (its header lists the trigger prompts), and
  `mcp-bridge.ts`, the bridge's MCP server without the bundle.
- `scripts/<domain>/<name>/`: every script has its own folder with `<name>.ts` and `<name>.test.ts`.
  Put its types in `<name>.types.ts` when needed.
  `agy/` probes the real CLI without prompting (`pnpm smoke`), `ci/` holds workflow entry points, and `release/`
  handles release metadata, notes and publishing to `origin`.

## Toolchain

Vite+ (`vp`) owns formatting, linting, the type check (tsrs, no `typescript` package), tests and hooks. Node and pnpm
versions are in `package.json` `engines`; pnpm downloads the `engines.runtime` Node when the local one does not match.

- `pnpm install` runs `prepare` (`vp config --no-agent`), which points `core.hooksPath` at `.vite-hooks/_`:
  `pre-commit` formats what is staged and runs `vp check --no-fmt`, `pre-push` runs `vp test`.
- `pnpm ready` (`vp check && vp test --coverage`) is the gate, with 100% coverage per file.
- `pnpm build` (`vp pack`) bundles each part into one minified ESM file for Node 26, without declarations (`dts:
  false`: nothing imports a plugin's types): `src/index.ts` into `dist/index.js` (the server part, `.` and
  `./server`) and `src/tui.ts` into `dist/tui.js` (the TUI part, `./tui`). Each part is its own build in `pack`, so
  they share no chunk and each file stands alone; keep it that way.
- **Every dependency is bundled.** `dist/index.js` imports only Node built-ins (`deps.onlyImport: []` fails the build
  otherwise), so it runs without `node_modules`, as a single plugin file; all packages are `devDependencies`. Its
  banner carries the licenses of what it bundles (`BUNDLED_LICENSES` in `vite.config.ts`): add a package there when it
  ends up in the bundle.
- **Except the TUI's own modules.** `dist/tui.js` imports only `@opentui/solid` and `solid-js` (`TUI_MODULES` in
  `vite.config.ts`), which OpenCode's Bun TUI rewrites to its own copies; a bundled copy would not share its renderer.
  Their devDependencies are pinned to the versions OpenCode ships (`@opentui/solid` 0.9.13, `solid-js` 1.9.17 for
  OpenCode 2.5.0): move them with OpenCode. The TUI build is not minified: OpenTUI's rewriter finds imports with
  `/(from\s+["'])/`, so a minified `from"solid-js"` loads the package's own copy, whose Solid context has no renderer
  (`No renderer found`).
- `@opencode/plugin` is used for types only (`import type`): OpenCode provides its own modules to plugins, and a value
  import would bundle Effect and OpenCode's schemas. The plugin is a plain object.
- `zod` is bundled because the ACP SDK validates with it, and stays full `zod`: the SDK imports `zod/v4` and its
  generated schemas use the chained API (`.optional()`, `.default()`, `.transform()`) that `zod/mini` lacks.
- Name new scripts `<tool>:<action>`.

## Code format

`vp fmt` settles spacing inside lines and import order within groups. These conventions are on top of it; follow them
in new code.

### TypeScript

- Functions and closures only; no classes. Strict TypeScript; no `any`, `enum` or non-null assertions.
- `isolatedDeclarations` is on: every export carries an explicit type (`export const CLIENT_INFO: Implementation`,
  explicit return types), not an inferred or `as const satisfies` one.
- Scripts run directly with Node. Keep code erasable, and write every relative import, `import type` included, with
  its `.ts` extension.
- Call a standard API directly at the call site rather than through a one-line pass-through helper that only names
  it (such as `Object.fromEntries(map)`).

### Types and imports

- A module's contract lives in a sibling `<module>.types.ts` in its folder (`client/client.ts` →
  `client/client.types.ts`): its exported types and the constants that are part of that contract, such as
  `CLIENT_INFO`. The implementation file holds the behavior and its private constants.
- Every type lives in the `*.types.ts`, also the ones only the module uses (aliases and internal state shapes): an
  implementation or script file declares no `type`. Each type has a JSDoc, and so does each of its properties.
- Value imports never carry inline `type` modifiers. Types come in separate `import type` statements, placed after
  every value import: local `import type` first, then external ones. A value and a type from the same file are two
  statements.
- A module-level object constant is written one property per line, nested objects included.

```ts
import { client, PROTOCOL_VERSION } from '@agentclientprotocol/sdk';

import { CLIENT_INFO } from './client.types.ts';

import type { AgyClient, AgyClientHandlers } from './client.types.ts';
import type { InitializeResponse, Stream } from '@agentclientprotocol/sdk';

const CANCELLED: RequestPermissionResponse = {
  outcome: {
    outcome: 'cancelled',
  },
};
```

### OpenCode hooks

- Each hook callback is a named function, `<hook>Callback` (`sdkCallback`, `modelRequestCallback`), typed with its
  domain's hook map: `AISDKHooks['sdk']` from `@opencode/plugin/promise/aisdk`, `SessionHooks['model.request']` from
  `@opencode/plugin/promise/session`, and so on. No `unknown` and no inline arrow in the `hook(...)` call.
- A callback that uses setup state is declared inside `setup`, before the registrations; one that uses nothing sits at
  module level.
- A callback passed to a function (`session.prompt`, `subscribe`) is a named function declared before the call, and
  the call passes its reference: `session.prompt(blocks, onUpdate, signal)`, not an inline arrow.
- The registrations are one line each, sharing `HOOK_OPTIONS` (`{ providerID: PROVIDER_ID }`).

```ts
function sdkCallback(input: AISDKHooks['sdk']): void {
  input.sdk = { languageModel };
}

await context.aisdk.hook('sdk', sdkCallback, HOOK_OPTIONS);
```

### Comments

- Comments on declarations, and on entries in config objects, are `/** */` blocks on their own lines, even for a
  single sentence. No one-line `/** text */`, and no `//` there.
- An exported function's JSDoc names its parameters and result with `@param` and `@returns`, after the description
  and a blank line.
- Every exported type has a JSDoc block, and so does **every property** of it, optional ones included. Say what the
  value is, its unit or range, what `null`, `undefined` or omission means, and who sets or reads it.
- A property whose type is a function documents it like a function: what it does, `@param` for each parameter,
  `@returns` unless it returns `void`, and an `@example` with a short, realistic ` ```ts ` snippet of how it is
  implemented (handlers) or called (methods). Document when it is called, what an abort or rejection does, and
  whether calling it twice is safe.
- `//` is for notes inside a function body only.
- No file-header comments: say what a file is for in this document or in its main export's JSDoc.

```ts
/**
 * Connects to an ACP server over `stream`, runs `initialize`, and returns the client.
 *
 * @param stream The stream to connect to the ACP server.
 * @param handlers The handlers for the ACP client.
 *
 * @returns A promise that resolves to the ACP client.
 */
```

A property in a `*.types.ts` file:

````ts
export type AgyClient = {
  /**
   * Sends `session/close`: ends a session on the server and frees what it holds. Closing an unknown session
   * resolves too.
   *
   * @param request The `sessionId` to close.
   *
   * @returns Resolves once the server has closed it.
   *
   * @example
   * ```ts
   * await acp.closeSession({ sessionId });
   * ```
   */
  readonly closeSession: (request: CloseSessionRequest) => Promise<void>;
  /**
   * Settles when the connection has closed, from either side.
   */
  readonly closed: Promise<void>;
};
````

### Blank lines

Group statements into blocks separated by one blank line:

- `let` and `const` declarations are separate blocks.
- A destructuring declaration (`const { agent } = connection;`) is its own block.
- A declaration initialized by an array or object literal (`const written: string[] = [];`) is its own block.
- A declaration whose initializer spans several lines (a multi-line call, an arrow function) is its own block.
- Single-line declarations that belong together stay together (`const cancelled = deferred(); const asked = …`).
- A blank line before `throw` or `return` that follows a side-effect statement (`connection.close(error);`).
- In tests, consecutive `expect` calls about the same thing form a block; separate blocks with a blank line, and leave
  one before the closing cleanup (`acp.close();`).
- In `vite.config.ts`, no blank lines between top-level keys; the `pack` section lists its keys alphabetically.
