/**
 * How long `agy acp` stays running with no active turns before the plugin closes it by default, in milliseconds (10
 * minutes).
 */
export const DEFAULT_IDLE_TIMEOUT: number = 10 * 60 * 1_000;

/**
 * The plugin's options, read from its entry in `opencode.json(c)`:
 * `{ "package": "@josegalre/opencode-plugin-antigravity-acp", "options": { "command": "agy", "args": ["--sandbox"], "autoCompact": "80%", "idleTimeout": "10m" } }`.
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
   * How long `agy acp` stays running with no active turns before the plugin closes it, in milliseconds. `0` disables
   * idle shutdown and keeps `agy` running until OpenCode closes. Defaults to `DEFAULT_IDLE_TIMEOUT`.
   */
  readonly idleTimeout: number;
};
