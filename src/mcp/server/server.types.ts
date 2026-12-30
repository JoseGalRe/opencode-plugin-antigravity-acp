import type { BridgeResponse } from '../bridge/bridge.types.ts';

/**
 * The MCP protocol version answered when the client's `initialize` names none.
 */
export const FALLBACK_PROTOCOL_VERSION = '2025-06-18';

/**
 * The `_meta` every tool in `tools/list` carries. Since agy 1.5.26 the tools of an ACP client's MCP servers load
 * lazily: the model sees only the generic `call_mcp_tool`, not their names or descriptions (so neither the Code Mode
 * catalog in `execute`'s). `antigravity/alwaysLoad` shows a tool to the model as `mcp_opencode_<tool>` with its
 * description, as every version before (verified with agy 1.5.27, 2026-12-09).
 */
export const ALWAYS_LOAD: Readonly<Record<string, boolean>> = {
  'antigravity/alwaysLoad': true,
};

/**
 * What the MCP server reads, writes and is configured by. The bridge entry passes the process's stdio and environment;
 * tests pass streams of their own.
 */
export type McpServerIo = {
  /**
   * Newline-delimited JSON-RPC from `agy`; the server stops when it ends.
   */
  readonly input: NodeJS.ReadableStream;
  /**
   * Where newline-delimited JSON-RPC to `agy` goes (`process.stdout`). An error on it (`EPIPE` once `agy` is gone)
   * stops the server: nothing more is written and it returns as if the input had ended.
   */
  readonly output: NodeJS.WritableStream;
  /**
   * The command-line arguments after the script (`process.argv.slice(2)`): `--antigravity-acp-bridge`, `--socket`,
   * `--session` and `--token`. When they do not parse, or a value is missing, the server lists no tools and fails
   * every call.
   */
  readonly args: readonly string[];
  /**
   * Receives the server's diagnostics; the bridge entry writes them to stderr, which `agy` keeps apart from the
   * protocol.
   *
   * @param message What went wrong.
   *
   * @example
   * ```ts
   * log: (message) => process.stderr.write(`${message}\n`),
   * ```
   */
  readonly log: (message: string) => void;
};

/**
 * A JSON-RPC request or response ID.
 */
export type JsonRpcId = string | number;

/**
 * A JSON-RPC message from `agy`, once its shape is checked.
 */
export type IncomingMessage = {
  /**
   * The request ID; `undefined` for a notification.
   */
  readonly id: JsonRpcId | undefined;
  /**
   * The method (`tools/call`).
   */
  readonly method: string;
  /**
   * The params, or an empty object when they are missing or not an object.
   */
  readonly params: Readonly<Record<string, unknown>>;
};

/**
 * The result the plugin sends back for a forwarded request; `undefined` when the plugin could not be reached.
 */
export type PluginResult = BridgeResponse['result'] | undefined;

/**
 * The connection to the plugin's socket, from the MCP server's side.
 */
export type PluginLink = {
  /**
   * Sends a `list` or `call` request, with the server's session and token, and waits for its answer.
   *
   * @param id The request ID, from `nextId`.
   * @param message The request without its ID.
   *
   * @returns The answer, or `undefined` when the connection failed or closed first.
   *
   * @example
   * ```ts
   * const listed = await link.request(id, { type: 'list', session });
   * ```
   */
  readonly request: (id: number, message: Readonly<Record<string, unknown>>) => Promise<PluginResult>;
  /**
   * Tells the plugin a forwarded call was cancelled; the call's `request` resolves with `undefined` at once.
   *
   * @param id The cancelled call's request ID.
   *
   * @example
   * ```ts
   * link.cancel(7);
   * ```
   */
  readonly cancel: (id: number) => void;
  /**
   * Closes the connection; waiting requests resolve with `undefined`. Safe to call more than once.
   *
   * @example
   * ```ts
   * link.close();
   * ```
   */
  readonly close: () => void;
};

/**
 * Where the plugin listens and what the server proves itself with, from the command line.
 */
export type PluginEndpoint = {
  /**
   * The Unix socket path or Windows pipe name.
   */
  readonly socket: string;
  /**
   * The OpenCode session the server serves.
   */
  readonly session: string;
  /**
   * The runtime's token, sent with every message.
   */
  readonly token: string;
};

/**
 * One answer read from the plugin's socket, once its shape is checked.
 */
export type PluginAnswer = {
  /**
   * The request it answers.
   */
  readonly id: number;
  /**
   * The checked result.
   */
  readonly result: NonNullable<PluginResult>;
};
