import type { ModelScope } from '../../opencode/models/models.types.ts';

/**
 * How long `agy acp` stays running with no active turns before the plugin closes it by default, in milliseconds (10
 * minutes).
 */
export const DEFAULT_IDLE_TIMEOUT: number = 10 * 60 * 1_000;

/**
 * The plugin's options, read from its entry in `opencode.json(c)`:
 * `{ "package": "@josegalre/opencode-plugin-antigravity-acp", "options": { "command": "agy", "args": ["--sandbox"], "autoCompact": "80%", "autoRetry": false, "idleTimeout": "10m", "tools": true, "toolsPromptMode": "default", "catalogLimit": 4096, "excludeTools": [], "models": "gemini" } }`.
 */
export type AntigravityOptions = {
  /**
   * The Antigravity CLI executable: `agy` on PATH by default, or an absolute path.
   */
  readonly command: string;
  /**
   * Extra `agy acp` flags, added after `DEFAULT_AGY_ARGS` (`acp --disable-telemetry`), such as `--sandbox`. Empty by
   * default. `--cloud_code_endpoint` is refused.
   */
  readonly args: readonly string[];
  /**
   * When `agy` compacts a conversation on its own: a token count (`700000`), a `K` or `M` shorthand (`800K`) or a
   * percentage of the model's window (`80%`), passed as `AGY_CLI_AUTO_COMPACT_OVERRIDE`. Missing by default, which
   * keeps `agy`'s own threshold.
   */
  readonly autoCompact?: string;
  /**
   * Whether the plugin may send one `continue` in the same session after the reported terminal 404 warning.
   * Defaults to `false`. OpenCode's own retry mechanism stays disabled.
   */
  readonly autoRetry: boolean;
  /**
   * Allow OpenCode child sessions to delegate tasks to `agy`. Off by default.
   */
  readonly allowSubagents: boolean;
  /**
   * How long `agy acp` stays running with no active turns before the plugin closes it, in milliseconds, and how long
   * one ACP session stays open without a turn of its own before the plugin closes that session alone (its tools
   * bridge server stops with it). `0` disables both and keeps `agy` and its sessions open until OpenCode closes.
   * Defaults to `DEFAULT_IDLE_TIMEOUT`.
   */
  readonly idleTimeout: number;
  /**
   * Whether `agy` gets OpenCode's tools (except the ones it has its own of) as the `opencode` MCP server, which
   * OpenCode runs under its own permissions. `true` by default; `false` passes no MCP server.
   */
  readonly tools: boolean;
  /**
   * The resolved guidance for a new ACP session with the bridge. `toolsPromptMode` selects the plugin's rules
   * (`default` → `true`), a string with the trimmed `toolsPromptText` after the rules (`append`) or instead of
   * them (`override`), or neither guidance nor Code Mode catalog (`off` → `false`). Only when the mode is omitted
   * does the legacy `toolsPrompt` apply: `true` by default, a replacement string, or `false` for off or blank text.
   */
  readonly toolsPrompt: boolean | string;
  /**
   * The most characters of the Code Mode catalog in `execute`'s description, a positive whole number;
   * `CATALOG_LIMIT` (4,096) by default. Over it, lines lose their descriptions, then whole groups go from the end.
   */
  readonly catalogLimit: number;
  /**
   * Which of the models `agy` offers are listed and run: `"gemini"` (default) only Gemini, `"all"` every model `agy`
   * offers this client, Claude included. With `"all"` the user takes on what Google's forum reply of 2026-11-02 says
   * (other models are for Google's own surfaces), which the terms of 2026-11-30 neither repeat nor withdraw, and is
   * bound by that model's own terms (§8: Anthropic's commercial terms for Claude).
   */
  readonly models: ModelScope;
  /**
   * Tools the bridge never offers `agy`, on top of the ones it has its own of: patterns matched against a tool's ID or
   * its Code Mode namespace, where `*` stands for any run of characters (`"review_*"`, `"mdn_mozilla"`). They leave
   * both the MCP server and the Code Mode part of the appended text. Empty by default. The plugin names no other
   * plugin's tools itself: this option, or that plugin's own session `context` hook scoped to `antigravity`, is where
   * they are left out.
   */
  readonly excludeTools: readonly string[];
};
