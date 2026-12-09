import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';

import { BRIDGE_ARG_OPTIONS, BRIDGE_SERVER_NAME, SESSION_ARG, SOCKET_ARG, TOKEN_ARG } from '../bridge/bridge.types.ts';

import { ALWAYS_LOAD, FALLBACK_PROTOCOL_VERSION } from './server.types.ts';

import type { BridgeTool, CallToolResult, McpContent } from '../bridge/bridge.types.ts';
import type {
  IncomingMessage,
  JsonRpcId,
  McpServerIo,
  PluginAnswer,
  PluginEndpoint,
  PluginLink,
  PluginResult,
} from './server.types.ts';

/**
 * What a call answers when the plugin cannot be reached: `agy` was not started by this plugin, or it went away.
 */
const UNREACHABLE: CallToolResult = {
  content: [
    {
      type: 'text',
      text: 'OpenCode is not reachable from this MCP server: its tools work only in a turn OpenCode sent to Antigravity.',
    },
  ],
  isError: true,
};

/**
 * Runs the bridge's MCP server: hand-written MCP over newline-delimited JSON-RPC on `io`, whose `tools/list` and
 * `tools/call` are answered by the plugin over its Unix socket. It never runs a tool itself. Without a reachable
 * plugin it lists no tools and fails every call.
 *
 * @param io The JSON-RPC streams and the environment.
 *
 * @returns Resolves when the input ends.
 */
export async function runMcpServer(io: McpServerIo): Promise<void> {
  const endpoint = endpointOf(io.args, io.log);

  // Forwarded calls by MCP request ID, registered before the plugin is reached so an early cancellation finds them;
  // cancelled ones are never sent, or get no answer.
  const forwarded = new Map<JsonRpcId, number>();
  const cancelled = new Set<JsonRpcId>();

  let link: Promise<PluginLink | undefined> | undefined;
  let nextId = 0;
  let gone = false;

  function send(message: Readonly<Record<string, unknown>>): void {
    if (!gone) {
      io.output.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    }
  }

  function plugin(): Promise<PluginLink | undefined> {
    link ??= endpoint === undefined ? Promise.resolve(undefined) : connect(endpoint);

    return link;
  }

  async function forward(message: Readonly<Record<string, unknown>>, mcpId?: JsonRpcId): Promise<PluginResult> {
    nextId += 1;

    const id = nextId;

    if (mcpId !== undefined) {
      forwarded.set(mcpId, id);
    }

    try {
      const current = await plugin();

      if (!current || (mcpId !== undefined && cancelled.has(mcpId))) {
        return undefined;
      }

      return await current.request(id, message);
    } finally {
      if (mcpId !== undefined) {
        forwarded.delete(mcpId);
      }
    }
  }

  async function call(id: JsonRpcId, params: Readonly<Record<string, unknown>>): Promise<void> {
    const name = params['name'];
    const args = params['arguments'];

    if (typeof name !== 'string') {
      send({ id, error: { code: -32602, message: 'tools/call needs a tool name' } });

      return;
    }

    const result = await forward({ type: 'call', name, arguments: isRecord(args) ? args : {} }, id);

    if (cancelled.delete(id)) {
      return;
    }

    send({ id, result: result && 'content' in result ? result : UNREACHABLE });
  }

  async function list(id: JsonRpcId): Promise<void> {
    const result = await forward({ type: 'list' });
    const tools = result && 'tools' in result ? result.tools : [];

    // Each tool is shown to the model by name and description, not behind `call_mcp_tool` (agy 1.5.26 and later).
    send({ id, result: { tools: tools.map((tool) => ({ ...tool, _meta: ALWAYS_LOAD })) } });
  }

  function request(id: JsonRpcId, method: string, params: Readonly<Record<string, unknown>>): void {
    switch (method) {
      case 'initialize': {
        const version = params['protocolVersion'];
        const protocolVersion = typeof version === 'string' ? version : FALLBACK_PROTOCOL_VERSION;

        send({
          id,
          result: {
            protocolVersion,
            capabilities: {
              tools: {
                listChanged: false,
              },
            },
            serverInfo: {
              name: BRIDGE_SERVER_NAME,
              version: '1.0.0',
            },
          },
        });

        break;
      }

      case 'ping':
      case 'server/discover': {
        // agy 1.5.20 sends `server/discover` first; an empty result is what the probe answered.
        send({ id, result: {} });

        break;
      }

      case 'tools/list': {
        void list(id);

        break;
      }

      case 'tools/call': {
        void call(id, params);

        break;
      }

      default: {
        send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
      }
    }
  }

  function notification(method: string, params: Readonly<Record<string, unknown>>): void {
    const requestId = params['requestId'];

    if (method !== 'notifications/cancelled' || (typeof requestId !== 'string' && typeof requestId !== 'number')) {
      return;
    }

    const id = forwarded.get(requestId);

    if (id === undefined) {
      return;
    }

    cancelled.add(requestId);

    const cancel = async () => {
      (await plugin())?.cancel(id);
    };

    void cancel();
  }

  const lines = createInterface({ input: io.input, crlfDelay: Infinity });

  // `agy` closed its end (it exited or was killed before this child): nobody reads the answers, so stop quietly
  // instead of dying on an unhandled `EPIPE`.
  function onOutputError(): void {
    gone = true;
    lines.close();
  }

  io.output.on('error', onOutputError);

  for await (const line of lines) {
    if (line.trim().length === 0) {
      continue;
    }

    const message = parseMessage(line);

    if (message === 'invalid') {
      send({ id: null, error: { code: -32700, message: 'Parse error' } });
    } else if (message) {
      if (message.id === undefined) {
        notification(message.method, message.params);
      } else {
        request(message.id, message.method, message.params);
      }
    }
  }

  (await link)?.close();
}

function endpointOf(args: readonly string[], log: McpServerIo['log']): PluginEndpoint | undefined {
  let values: Record<string, unknown>;

  try {
    ({ values } = parseArgs({ args: [...args], options: BRIDGE_ARG_OPTIONS, strict: true, allowPositionals: false }));
  } catch (error: unknown) {
    log(`antigravity-acp bridge: bad arguments, OpenCode is unreachable: ${String(error)}`);

    return undefined;
  }

  const socket = values[SOCKET_ARG];
  const session = values[SESSION_ARG];
  const token = values[TOKEN_ARG];

  if (typeof socket !== 'string' || typeof session !== 'string' || typeof token !== 'string') {
    log('antigravity-acp bridge: --socket, --session and --token are required; OpenCode is unreachable');

    return undefined;
  }

  return { socket, session, token };
}

function connect(endpoint: PluginEndpoint): Promise<PluginLink | undefined> {
  const { session, token } = endpoint;

  const waiting = new Map<number, (result: PluginResult) => void>();
  const socket = createConnection(endpoint.socket);

  let closed = false;

  function settleAll(): void {
    closed = true;

    for (const resolve of waiting.values()) {
      resolve(undefined);
    }

    waiting.clear();
  }

  const lines = createInterface({ input: socket });

  // readline re-emits the socket's errors; the socket's own handler below deals with them.
  lines.on('error', () => {});

  lines.on('line', (line) => {
    const response = parseResponse(line);

    if (response) {
      waiting.get(response.id)?.(response.result);
      waiting.delete(response.id);
    }
  });

  socket.on('close', settleAll);

  const link: PluginLink = {
    request: (id, message) => {
      if (closed) {
        return Promise.resolve(undefined);
      }

      return new Promise((resolve) => {
        waiting.set(id, resolve);

        socket.write(`${JSON.stringify({ ...message, id, session, token })}\n`);
      });
    },
    cancel: (id) => {
      waiting.get(id)?.(undefined);
      waiting.delete(id);

      socket.write(`${JSON.stringify({ type: 'cancel', id, token })}\n`);
    },
    close: () => {
      socket.destroy();
      settleAll();
    },
  };

  return new Promise((resolve) => {
    socket.once('connect', () => resolve(link));

    socket.on('error', () => {
      settleAll();
      resolve(undefined);
    });
  });
}

function parseMessage(line: string): IncomingMessage | 'invalid' | undefined {
  let value: unknown;

  try {
    value = JSON.parse(line);
  } catch {
    return 'invalid';
  }

  if (!isRecord(value) || typeof value['method'] !== 'string') {
    // A response to nothing this server asked, or not JSON-RPC: ignored.
    return undefined;
  }

  const id = value['id'];
  const params = value['params'];

  return {
    id: typeof id === 'string' || typeof id === 'number' ? id : undefined,
    method: value['method'],
    params: isRecord(params) ? params : {},
  };
}

function parseResponse(line: string): PluginAnswer | undefined {
  let value: unknown;

  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }

  if (!isRecord(value) || typeof value['id'] !== 'number' || !isRecord(value['result'])) {
    return undefined;
  }

  const result = value['result'];

  if (Array.isArray(result['tools'])) {
    return { id: value['id'], result: { tools: result['tools'].filter(isTool) } };
  }

  if (Array.isArray(result['content'])) {
    return {
      id: value['id'],
      result: {
        content: result['content'].filter(isContent),
        ...(result['isError'] === true ? { isError: true } : {}),
      },
    };
  }

  return undefined;
}

function isTool(value: unknown): value is BridgeTool {
  return (
    isRecord(value) &&
    typeof value['name'] === 'string' &&
    typeof value['description'] === 'string' &&
    isRecord(value['inputSchema'])
  );
}

function isContent(value: unknown): value is McpContent {
  if (!isRecord(value)) {
    return false;
  }

  if (value['type'] === 'text') {
    return typeof value['text'] === 'string';
  }

  return value['type'] === 'image' && typeof value['data'] === 'string' && typeof value['mimeType'] === 'string';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
