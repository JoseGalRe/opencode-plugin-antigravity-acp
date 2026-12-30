import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

import { BRIDGE_FLAG, BRIDGE_SERVER_NAME, SESSION_ARG, SOCKET_ARG, TOKEN_ARG } from './bridge.types.ts';

import type {
  BridgeRequest,
  BridgeResponse,
  BridgeTool,
  CallToolResult,
  Listening,
  OpenCalls,
  ToolBridge,
  ToolBridgeOptions,
} from './bridge.types.ts';
import type { McpServerStdio } from '@agentclientprotocol/sdk';
import type { Socket } from 'node:net';

/**
 * The answer to a call for a tool the session does not offer.
 */
const NOT_OFFERED: CallToolResult = {
  content: [
    {
      type: 'text',
      text: 'OpenCode does not offer this tool in this session.',
    },
  ],
  isError: true,
};

/**
 * Creates the plugin's end of the bridge, with a fresh random token. Nothing listens until `start`.
 *
 * @param options How `agy` starts the MCP server, where calls go and where diagnostics go.
 *
 * @returns The bridge.
 */
export function createToolBridge(options: ToolBridgeOptions): ToolBridge {
  const tools = new Map<string, readonly BridgeTool[]>();
  const sockets = new Set<Socket>();
  const token = randomBytes(32).toString('hex');

  let started: Promise<Listening> | undefined;
  let socketPath: string | undefined;
  let disposed = false;

  function offered(sessionID: string): ReadonlySet<string> {
    return new Set((tools.get(sessionID) ?? []).map((tool) => tool.name));
  }

  async function list(sessionID: string): Promise<readonly BridgeTool[]> {
    const recorded = tools.get(sessionID) ?? [];

    if (!options.describe) {
      return recorded;
    }

    try {
      return await options.describe(sessionID, recorded);
    } catch (error: unknown) {
      options.log('could not describe the bridged tools; listing them as offered', error);

      return recorded;
    }
  }

  // `list` never rejects; it may wait (OpenCode's registry), and the server may have gone meanwhile.
  async function answerList(socket: Socket, id: number, sessionID: string): Promise<void> {
    const listed = await list(sessionID);

    if (!socket.destroyed) {
      answer(socket, { type: 'result', id, result: { tools: listed } });
    }
  }

  function handle(socket: Socket, open: OpenCalls, request: BridgeRequest): void {
    if (request.type === 'list') {
      void answerList(socket, request.id, request.session);

      return;
    }

    if (request.type === 'cancel') {
      open.get(request.id)?.abort();
      open.delete(request.id);

      return;
    }

    if (!offered(request.session).has(request.name)) {
      answer(socket, { type: 'result', id: request.id, result: NOT_OFFERED });

      return;
    }

    const controller = new AbortController();

    open.set(request.id, controller);

    options.onCall({
      sessionID: request.session,
      name: request.name,
      arguments: request.arguments,
      signal: controller.signal,
      respond: (result) => {
        if (controller.signal.aborted || open.get(request.id) !== controller) {
          return;
        }

        open.delete(request.id);

        answer(socket, { type: 'result', id: request.id, result });
      },
    });
  }

  function connection(socket: Socket): void {
    const open: OpenCalls = new Map();

    sockets.add(socket);

    const onClose = () => {
      sockets.delete(socket);

      for (const controller of open.values()) {
        controller.abort();
      }

      open.clear();
    };

    socket.on('error', (error) => options.log('bridge connection failed', error));
    socket.on('close', onClose);

    const lines = createInterface({ input: socket });

    // readline re-emits the socket's errors, already logged above.
    lines.on('error', () => {});

    lines.on('line', (line) => {
      const request = parseRequest(line);

      if (request?.token !== token) {
        // Not one of the servers this runtime started: nothing it sends is trusted.
        options.log('bridge dropped a connection with a malformed or unauthenticated message');
        socket.destroy();

        return;
      }

      handle(socket, open, request);
    });
  }

  async function listen(): Promise<Listening> {
    // Windows removes the pipe on close. Unix needs a private (0700) directory and explicit cleanup.
    const directory = os.platform() === 'win32' ? undefined : await mkdtemp(join(os.tmpdir(), 'antigravity-acp-'));
    const path = directory ? join(directory, 'bridge.sock') : `\\\\.\\pipe\\antigravity-acp-${randomBytes(16).toString('hex')}`;
    const server = createServer(connection);
    const cleanup = directory ? () => rmSync(directory, { recursive: true, force: true }) : undefined;

    if (cleanup) {
      process.once('exit', cleanup);
    }

    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);

        server.listen(path, () => {
          server.off('error', reject);
          resolve();
        });
      });
    } catch (error: unknown) {
      if (cleanup) {
        process.off('exit', cleanup);
        cleanup();
      }

      throw error;
    }

    server.unref();

    return { server, directory, path, cleanup };
  }

  return {
    start: async () => {
      if (disposed) {
        throw new Error('The tool bridge was disposed');
      }

      started ??= listen().catch((error: unknown) => {
        // A failed start is retried by the next call.
        started = undefined;

        throw error;
      });

      const { path } = await started;

      socketPath = path;

      return path;
    },
    server: (sessionID): McpServerStdio => {
      if (socketPath === undefined) {
        throw new Error('The tool bridge has not started');
      }

      return {
        name: BRIDGE_SERVER_NAME,
        command: options.launch.command,
        args: [
          ...options.launch.args,
          `--${BRIDGE_FLAG}`,
          `--${SOCKET_ARG}`,
          socketPath,
          `--${SESSION_ARG}`,
          sessionID,
          `--${TOKEN_ARG}`,
          token,
        ],
        env: [],
      };
    },
    setTools: (sessionID, listed) => {
      tools.set(sessionID, listed);
    },
    offered,
    dispose: async () => {
      if (disposed) {
        return;
      }

      disposed = true;

      const listening = await started?.catch(() => undefined);

      if (!listening) {
        return;
      }

      for (const socket of sockets) {
        socket.destroy();
      }

      await new Promise<void>((resolve) => {
        listening.server.close(() => resolve());
      });

      if (listening.directory && listening.cleanup) {
        process.off('exit', listening.cleanup);
        await rm(listening.directory, { recursive: true, force: true });
      }
    },
  };
}

function answer(socket: Socket, response: BridgeResponse): void {
  socket.write(`${JSON.stringify(response)}\n`);
}

function parseRequest(line: string): BridgeRequest | undefined {
  let value: unknown;

  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }

  if (!isRecord(value)) {
    return undefined;
  }

  const { type, id, session, token, name, arguments: args } = value;

  if (typeof id !== 'number' || typeof token !== 'string') {
    return undefined;
  }

  if (type === 'cancel') {
    return { type, id, token };
  }

  if (typeof session !== 'string') {
    return undefined;
  }

  if (type === 'list') {
    return { type, id, session, token };
  }

  if (type !== 'call' || typeof name !== 'string') {
    return undefined;
  }

  return { type, id, session, token, name, arguments: isRecord(args) ? args : {} };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
