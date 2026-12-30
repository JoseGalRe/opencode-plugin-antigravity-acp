import type { McpServerStdio } from '@agentclientprotocol/sdk';
import type { Server } from 'node:net';
import type { ParseArgsOptionsConfig } from 'node:util';

/**
 * The name `agy` knows the bridge by: the model sees its tools as `mcp_opencode_<tool>`.
 */
export const BRIDGE_SERVER_NAME = 'opencode';

/**
 * The flag (`--antigravity-acp-bridge`) that makes `dist/index.js`, run as the main module, the bridge's MCP server.
 * OpenCode importing the plugin never runs it.
 */
export const BRIDGE_FLAG: string = 'antigravity-acp-bridge';

/**
 * The argument with the bridge's Unix socket path or Windows named pipe (`--socket <path>`).
 */
export const SOCKET_ARG: string = 'socket';

/**
 * The argument with the OpenCode session whose tools the server serves (`--session <id>`).
 */
export const SESSION_ARG: string = 'session';

/**
 * The argument with the runtime's random token (`--token <hex>`), which every socket message carries; the plugin
 * drops a connection whose message does not.
 */
export const TOKEN_ARG: string = 'token';

/**
 * The bridge's command line for `parseArgs` from `node:util`.
 */
export const BRIDGE_ARG_OPTIONS: ParseArgsOptionsConfig = {
  [BRIDGE_FLAG]: {
    type: 'boolean',
  },
  [SOCKET_ARG]: {
    type: 'string',
  },
  [SESSION_ARG]: {
    type: 'string',
  },
  [TOKEN_ARG]: {
    type: 'string',
  },
};

/**
 * One OpenCode tool as the bridge offers it in MCP `tools/list`.
 */
export type BridgeTool = {
  /**
   * The OpenCode tool name (`skill`), which is also the MCP tool name.
   */
  readonly name: string;
  /**
   * What the tool does, from OpenCode; empty when OpenCode gave none.
   */
  readonly description: string;
  /**
   * The JSON Schema of the tool's arguments, from OpenCode.
   */
  readonly inputSchema: Readonly<Record<string, unknown>>;
};

/**
 * One item of an MCP `CallToolResult`'s `content`.
 */
export type McpContent =
  | {
      /**
       * Text content.
       */
      readonly type: 'text';
      /**
       * The text.
       */
      readonly text: string;
    }
  | {
      /**
       * Image content.
       */
      readonly type: 'image';
      /**
       * The image, base64.
       */
      readonly data: string;
      /**
       * Its media type (`image/png`).
       */
      readonly mimeType: string;
    };

/**
 * The MCP `CallToolResult` the bridge answers a `tools/call` with.
 */
export type CallToolResult = {
  /**
   * What the tool returned.
   */
  readonly content: readonly McpContent[];
  /**
   * `true` when the tool failed or was denied; omitted on success.
   */
  readonly isError?: boolean;
};

/**
 * A message from the MCP server process to the plugin over the bridge socket, one JSON object per line. `id` is the
 * MCP server's own counter, unique on its connection; `token` is the runtime's token (`--token`).
 */
export type BridgeRequest =
  | {
      /**
       * Asks for the tools to answer `tools/list` with.
       */
      readonly type: 'list';
      /**
       * The request ID the answer carries back.
       */
      readonly id: number;
      /**
       * The OpenCode session from `--session`.
       */
      readonly session: string;
      /**
       * The runtime's token.
       */
      readonly token: string;
    }
  | {
      /**
       * Forwards a `tools/call`.
       */
      readonly type: 'call';
      /**
       * The request ID the answer carries back, and a later `cancel` names.
       */
      readonly id: number;
      /**
       * The OpenCode session from `--session`.
       */
      readonly session: string;
      /**
       * The runtime's token.
       */
      readonly token: string;
      /**
       * The MCP tool name, which is the OpenCode tool name.
       */
      readonly name: string;
      /**
       * The call's arguments.
       */
      readonly arguments: Readonly<Record<string, unknown>>;
    }
  | {
      /**
       * `agy` cancelled a forwarded call (`notifications/cancelled`).
       */
      readonly type: 'cancel';
      /**
       * The ID of the `call` it cancels.
       */
      readonly id: number;
      /**
       * The runtime's token.
       */
      readonly token: string;
    };

/**
 * The plugin's answer to a `list` or `call` request over the bridge socket.
 */
export type BridgeResponse = {
  /**
   * Always `result`.
   */
  readonly type: 'result';
  /**
   * The request it answers.
   */
  readonly id: number;
  /**
   * `{ tools }` for a `list`, a `CallToolResult` for a `call`.
   */
  readonly result: { readonly tools: readonly BridgeTool[] } | CallToolResult;
};

/**
 * How `agy` starts the MCP server: `node` from `PATH` on the plugin bundle (`node …/dist/index.js`). Tests point it at
 * the source entry. The server gets no environment of its own (`env: []`).
 */
export type BridgeLaunch = {
  /**
   * The executable: `node`, resolved from `PATH` by `agy`.
   */
  readonly command: string;
  /**
   * Its arguments: the script that runs the bridge. The bridge's own (`--antigravity-acp-bridge`, `--socket`,
   * `--session`, `--token`) follow them.
   */
  readonly args: readonly string[];
};

/**
 * A `tools/call` that reached the plugin, waiting for OpenCode to run the tool.
 */
export type IncomingCall = {
  /**
   * The OpenCode session the server was started for.
   */
  readonly sessionID: string;
  /**
   * The OpenCode tool to run, one the session offers.
   */
  readonly name: string;
  /**
   * Its arguments.
   */
  readonly arguments: Readonly<Record<string, unknown>>;
  /**
   * Answers the call. Only the first answer is sent; answering after `signal` aborted, or after the server went
   * away, does nothing.
   *
   * @param result The MCP result.
   *
   * @example
   * ```ts
   * call.respond({ content: [{ type: 'text', text: 'done' }] });
   * ```
   */
  readonly respond: (result: CallToolResult) => void;
  /**
   * Aborts when `agy` cancels the call (its 3-minute limit, `session/cancel`) or the server disconnects.
   */
  readonly signal: AbortSignal;
};

/**
 * What the plugin's end of the bridge needs.
 */
export type ToolBridgeOptions = {
  /**
   * How `agy` starts the MCP server.
   */
  readonly launch: BridgeLaunch;
  /**
   * Receives every forwarded `tools/call`.
   *
   * @param call The call, answered through `call.respond`.
   *
   * @example
   * ```ts
   * onCall: (call) => turns.call(call.sessionID, call),
   * ```
   */
  readonly onCall: (call: IncomingCall) => void;
  /**
   * Rewrites a session's tools as `tools/list` serves them, each time an MCP server asks (when `agy` starts it for a
   * new, resumed or loaded session); only what `agy` reads changes, not which tools are offered. A rejection serves the
   * tools unchanged, logged. Omitted: they are served as recorded.
   *
   * @param sessionID The OpenCode session the server belongs to.
   * @param tools The session's tools, as last recorded by `setTools`.
   *
   * @returns The tools to list, in the same order.
   *
   * @example
   * ```ts
   * describe: async (sessionID, tools) => withCatalog(tools, await registryOf(sessionID)),
   * ```
   */
  readonly describe?: (sessionID: string, tools: readonly BridgeTool[]) => Promise<readonly BridgeTool[]>;
  /**
   * Receives diagnostics.
   *
   * @param message What happened.
   * @param detail The error, when there is one.
   *
   * @example
   * ```ts
   * log: (message, detail) => console.warn(message, detail),
   * ```
   */
  readonly log: (message: string, detail?: unknown) => void;
};

/**
 * The plugin's end of the bridge: one local IPC server per runtime, using a Unix socket in a private temporary
 * directory or a Windows named pipe. Each MCP server process connects to it.
 */
export type ToolBridge = {
  /**
   * Starts listening, once; later calls return the same path.
   *
   * @returns The Unix socket path or Windows pipe name.
   *
   * @example
   * ```ts
   * const socket = await bridge.start();
   * ```
   */
  readonly start: () => Promise<string>;
  /**
   * The ACP `mcpServers` entry for an OpenCode session. Call after `start` resolved.
   *
   * @param sessionID The OpenCode session.
   *
   * @returns The stdio server entry named `opencode`.
   *
   * @example
   * ```ts
   * await client.newSession({ cwd, mcpServers: [bridge.server(sessionID)] });
   * ```
   */
  readonly server: (sessionID: string) => McpServerStdio;
  /**
   * Records the tools an OpenCode session offers, served on `tools/list`; calls to any other tool are refused. Call it
   * on every request of the session, also with an empty list.
   *
   * @param sessionID The OpenCode session.
   * @param tools Its bridgeable tools; empty for none.
   *
   * @example
   * ```ts
   * bridge.setTools(sessionID, bridgeableTools(options.tools));
   * ```
   */
  readonly setTools: (sessionID: string, tools: readonly BridgeTool[]) => void;
  /**
   * The names of the tools an OpenCode session offers now (the latest `setTools`).
   *
   * @param sessionID The OpenCode session.
   *
   * @returns The tool names; empty when the session offers none.
   *
   * @example
   * ```ts
   * if (bridge.offered(sessionID).has('skill')) {
   *   // agy may call it
   * }
   * ```
   */
  readonly offered: (sessionID: string) => ReadonlySet<string>;
  /**
   * Closes the server and its connections and removes any private directory. Safe to call more than once.
   *
   * @returns Resolves once the endpoint has been released.
   *
   * @example
   * ```ts
   * await bridge.dispose();
   * ```
   */
  readonly dispose: () => Promise<void>;
};

/**
 * One connection's forwarded calls still waiting for an answer, by request ID.
 */
export type OpenCalls = Map<number, AbortController>;

/**
 * The listening server and the local endpoint shared with MCP server processes.
 */
export type Listening = {
  /**
   * The socket server.
   */
  readonly server: Server;
  /**
   * The private (0700) directory that holds the socket, or `undefined` for a Windows pipe.
   */
  readonly directory: string | undefined;
  /**
   * The Unix socket path or Windows pipe name.
   */
  readonly path: string;
  /**
   * Removes `directory` if the process exits without `dispose`; `dispose` unregisters it. Windows owns pipe
   * cleanup, so this is `undefined` there.
   */
  readonly cleanup: (() => void) | undefined;
};
