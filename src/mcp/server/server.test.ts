import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, it } from 'vite-plus/test';

import { createToolBridge } from '../bridge/bridge.ts';

import { runMcpServer } from './server.ts';

import type { IncomingCall, ToolBridge } from '../bridge/bridge.types.ts';

type Client = {
  request: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  notify: (method: string, params?: Record<string, unknown>) => void;
  raw: (line: string) => void;
  next: () => Promise<Record<string, unknown>>;
  end: () => Promise<void>;
};

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

function startServer(args: readonly string[], logs: string[] = []): Client {
  const input = new PassThrough();
  const output = new PassThrough();
  const queued: Array<Record<string, unknown>> = [];
  const waiters: Array<(message: Record<string, unknown>) => void> = [];

  let buffered = '';
  let id = 0;

  output.setEncoding('utf8');

  output.on('data', (chunk: string) => {
    buffered += chunk;

    let newline = buffered.indexOf('\n');

    while (newline >= 0) {
      const message = JSON.parse(buffered.slice(0, newline)) as Record<string, unknown>;

      buffered = buffered.slice(newline + 1);
      newline = buffered.indexOf('\n');

      const waiter = waiters.shift();

      if (waiter) {
        waiter(message);
      } else {
        queued.push(message);
      }
    }
  });

  const running = runMcpServer({ input, output, args, log: (message) => logs.push(message) });

  function next(): Promise<Record<string, unknown>> {
    const message = queued.shift();

    return message ? Promise.resolve(message) : new Promise((resolve) => waiters.push(resolve));
  }

  const client: Client = {
    request: async (method, params) => {
      id += 1;
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);

      return next();
    },
    notify: (method, params) => {
      input.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    },
    raw: (line) => {
      input.write(`${line}\n`);
    },
    next,
    end: async () => {
      input.end();
      await running;
    },
  };

  cleanups.push(() => client.end());

  return client;
}

function startBridge(onCall: (call: IncomingCall) => void): ToolBridge {
  const bridge = createToolBridge({
    launch: {
      command: 'node',
      args: ['/plugin/index.js'],
    },
    onCall,
    log: () => {},
  });

  cleanups.push(() => bridge.dispose());

  return bridge;
}

const SKILL = {
  name: 'skill',
  description: 'Load a skill',
  inputSchema: {
    type: 'object',
  },
};

type Endpoint = {
  socket: string | undefined;
  session: string | undefined;
  token: string | undefined;
};

/**
 * The bridge's command line for an endpoint, as the plugin writes it after the script.
 */
function argsOf(endpoint: Endpoint): string[] {
  return [
    '--antigravity-acp-bridge',
    ...(endpoint.socket === undefined ? [] : ['--socket', endpoint.socket]),
    ...(endpoint.session === undefined ? [] : ['--session', endpoint.session]),
    ...(endpoint.token === undefined ? [] : ['--token', endpoint.token]),
  ];
}

/**
 * The endpoint the bridge names in a session's MCP server entry.
 */
async function endpointFor(bridge: ToolBridge, session: string): Promise<Endpoint> {
  await bridge.start();

  const args = bridge.server(session).args;
  const value = (name: string) => args[args.indexOf(name) + 1];

  return {
    socket: value('--socket'),
    session: value('--session'),
    token: value('--token'),
  };
}

describe('runMcpServer', () => {
  it('initializes with the client protocol version and answers ping and discovery', async () => {
    const client = startServer([]);

    expect(await client.request('initialize', { protocolVersion: '2025-03-26' })).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: {
          tools: {
            listChanged: false,
          },
        },
        serverInfo: {
          name: 'opencode',
          version: '1.0.0',
        },
      },
    });

    expect(await client.request('initialize')).toMatchObject({ result: { protocolVersion: '2025-06-18' } });
    expect(await client.request('ping')).toEqual({ jsonrpc: '2.0', id: 3, result: {} });
    expect(await client.request('server/discover')).toEqual({ jsonrpc: '2.0', id: 4, result: {} });
  });

  it('answers unknown methods with method-not-found, bad JSON with a parse error, and ignores the rest', async () => {
    const client = startServer([]);

    client.notify('notifications/initialized');
    client.notify('notifications/cancelled', { requestId: 99 });
    client.notify('notifications/cancelled', {});

    client.raw('');
    client.raw('{"jsonrpc":"2.0","id":5,"result":{}}');
    client.raw('{"jsonrpc":"2.0","method":"x","params":[1]}');

    expect(await client.request('resources/list')).toEqual({
      jsonrpc: '2.0',
      id: 1,
      error: {
        code: -32601,
        message: 'Method not found: resources/list',
      },
    });

    client.raw('{nope');

    expect(await client.next()).toEqual({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  });

  it('stops quietly when its output fails because agy is gone, and drops the answers still on their way', async () => {
    const { promise: asked, resolve: onAsked } = Promise.withResolvers<void>();
    const { promise: release, resolve: answer } = Promise.withResolvers<void>();

    const bridge = createToolBridge({
      launch: {
        command: 'node',
        args: ['/plugin/index.js'],
      },
      onCall: () => {},
      describe: async (_sessionID, tools) => {
        onAsked();
        await release;

        return tools;
      },
      log: () => {},
    });

    cleanups.push(() => bridge.dispose());
    bridge.setTools('ses_gone', [SKILL]);

    const input = new PassThrough();
    const output = new PassThrough();
    const written: string[] = [];

    output.on('data', (chunk: Buffer) => written.push(String(chunk)));

    const running = runMcpServer({
      input,
      output,
      args: argsOf(await endpointFor(bridge, 'ses_gone')),
      log: () => {},
    });

    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`);
    await asked;

    output.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    answer();

    await running;
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(written).toEqual([]);
  });

  it('lists no tools and fails calls when no plugin is reachable', async () => {
    const client = startServer([]);

    expect(await client.request('tools/list')).toEqual({ jsonrpc: '2.0', id: 1, result: { tools: [] } });

    expect(await client.request('tools/call', { name: 'skill', arguments: {} })).toMatchObject({
      result: { isError: true, content: [{ type: 'text' }] },
    });

    expect(await client.request('tools/call', {})).toMatchObject({ error: { code: -32602 } });
  });

  it('acts unreachable and says why on stderr when its arguments do not parse or miss a value', async () => {
    for (const args of [
      ['--antigravity-acp-bridge', '--socket'],
      ['--antigravity-acp-bridge', '--unknown', 'x'],
      ['--antigravity-acp-bridge', 'positional'],
      ['--antigravity-acp-bridge', '--socket', '/tmp/s.sock', '--session', 'ses_1'],
    ]) {
      const logs: string[] = [];
      const client = startServer(args, logs);

      expect(await client.request('initialize', { protocolVersion: '2025-06-18' })).toMatchObject({
        result: { protocolVersion: '2025-06-18' },
      });
      expect(await client.request('tools/list')).toMatchObject({ result: { tools: [] } });
      expect(await client.request('tools/call', { name: 'skill' })).toMatchObject({ result: { isError: true } });
      expect(logs).toEqual([expect.stringMatching(/^antigravity-acp bridge: .*unreachable/)]);
    }
  });

  it('lists no tools when the socket does not exist', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'bridge-missing-'));

    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));

    const client = startServer(argsOf({ socket: join(directory, 'none.sock'), session: 'ses_1', token: 'token' }));

    expect(await client.request('tools/list')).toEqual({ jsonrpc: '2.0', id: 1, result: { tools: [] } });
  });

  it("lists the session's tools and forwards its calls", async () => {
    const calls: IncomingCall[] = [];

    const bridge = startBridge((call) => {
      calls.push(call);
      call.respond({ content: [{ type: 'text', text: `ran ${call.name}` }] });
      call.respond({ content: [{ type: 'text', text: 'twice' }] });
    });

    bridge.setTools('ses_1', [SKILL]);

    const client = startServer(argsOf(await endpointFor(bridge, 'ses_1')));

    // Each tool asks agy to show it to the model directly, not behind `call_mcp_tool` (agy 1.5.26).
    expect(await client.request('tools/list')).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { tools: [{ ...SKILL, _meta: { 'antigravity/alwaysLoad': true } }] },
    });

    expect(
      await client.request('tools/call', { name: 'skill', arguments: { name: 'tdd' }, _meta: { progressToken: 1 } }),
    ).toEqual({
      jsonrpc: '2.0',
      id: 2,
      result: { content: [{ type: 'text', text: 'ran skill' }] },
    });

    expect(await client.request('tools/call', { name: 'skill', arguments: 'bad' })).toMatchObject({
      result: { content: [{ type: 'text', text: 'ran skill' }] },
    });

    expect(calls.map(({ sessionID, name, arguments: args }) => ({ sessionID, name, args }))).toEqual([
      { sessionID: 'ses_1', name: 'skill', args: { name: 'tdd' } },
      { sessionID: 'ses_1', name: 'skill', args: {} },
    ]);
  });

  it('refuses a call for a tool the session does not offer, without asking the plugin to run it', async () => {
    const calls: IncomingCall[] = [];
    const bridge = startBridge((call) => calls.push(call));

    bridge.setTools('ses_1', [SKILL]);
    bridge.setTools('ses_2', [{ ...SKILL, name: 'question' }]);

    const client = startServer(argsOf(await endpointFor(bridge, 'ses_1')));

    expect(await client.request('tools/call', { name: 'question' })).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { content: [{ type: 'text', text: 'OpenCode does not offer this tool in this session.' }], isError: true },
    });

    expect(calls).toEqual([]);
  });

  it('acts unreachable without the token, and the plugin drops a connection with a wrong one', async () => {
    const calls: IncomingCall[] = [];
    const bridge = startBridge((call) => calls.push(call));

    bridge.setTools('ses_1', [SKILL]);

    const endpoint = await endpointFor(bridge, 'ses_1');
    const missing = startServer(argsOf({ ...endpoint, token: undefined }));

    expect(await missing.request('tools/list')).toMatchObject({ result: { tools: [] } });

    const forged = startServer(argsOf({ ...endpoint, token: 'forged' }));

    expect(await forged.request('tools/list')).toMatchObject({ result: { tools: [] } });
    expect(await forged.request('tools/call', { name: 'skill' })).toMatchObject({ result: { isError: true } });

    expect(calls).toEqual([]);
  });

  it('lists nothing for a session the plugin does not know', async () => {
    const bridge = startBridge(() => {});
    const client = startServer(argsOf({ ...(await endpointFor(bridge, 'ses_1')), session: 'ses_unknown' }));

    expect(await client.request('tools/list')).toMatchObject({ result: { tools: [] } });
  });

  it('cancels a forwarded call and never answers it, even when the result comes later', async () => {
    const calls: IncomingCall[] = [];
    const bridge = startBridge((call) => calls.push(call));

    bridge.setTools('ses_1', [SKILL]);

    const client = startServer(argsOf(await endpointFor(bridge, 'ses_1')));

    client.raw(JSON.stringify({ jsonrpc: '2.0', id: 'call-1', method: 'tools/call', params: { name: 'skill' } }));

    await expect.poll(() => calls.length).toBe(1);

    client.notify('notifications/cancelled', { requestId: 'call-1', reason: 'timed out' });

    await expect.poll(() => calls[0]?.signal.aborted).toBe(true);

    calls[0]?.respond({ content: [{ type: 'text', text: 'late' }] });

    expect(await client.request('ping')).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
  });

  it('never forwards a call cancelled while the server is still connecting', async () => {
    const calls: IncomingCall[] = [];
    const bridge = startBridge((call) => calls.push(call));

    bridge.setTools('ses_1', [SKILL]);

    const client = startServer(argsOf(await endpointFor(bridge, 'ses_1')));

    // Both lines arrive before the socket connects.
    client.raw(
      `${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'skill' } })}\n${JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/cancelled',
        params: { requestId: 7 },
      })}`,
    );

    expect(await client.request('ping')).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
    expect(await client.request('tools/list')).toMatchObject({ id: 2 });

    expect(calls).toEqual([]);
  });

  it('fails a waiting call when the plugin goes away', async () => {
    const calls: IncomingCall[] = [];
    const bridge = startBridge((call) => calls.push(call));

    bridge.setTools('ses_1', [SKILL]);

    const client = startServer(argsOf(await endpointFor(bridge, 'ses_1')));
    const answered = client.request('tools/call', { name: 'skill' });

    await expect.poll(() => calls.length).toBe(1);
    await bridge.dispose();

    expect(await answered).toMatchObject({ result: { isError: true } });
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(await client.request('tools/list')).toMatchObject({ result: { tools: [] } });
  });

  it('ignores malformed answers from the socket', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'bridge-bad-'));
    const path = process.platform === 'win32' ? `\\\\.\\pipe\\bridge-test-${randomUUID()}` : join(directory, 'bad.sock');

    const server = createServer((socket) => {
      socket.on('data', () => {
        socket.write('not json\n{"id":"x"}\n{"id":1,"result":{"other":true}}\n');
        socket.write(
          `${JSON.stringify({ id: 1, result: { tools: [SKILL, { name: 1 }, null] } })}\n${JSON.stringify({
            id: 2,
            result: {
              content: [{ type: 'text', text: 'ok' }, { type: 'image', data: 'AA', mimeType: 'image/png' }, { type: 'x' }, 1],
            },
          })}\n`,
        );
      });
    });

    await new Promise<void>((resolve) => server.listen(path, resolve));

    cleanups.push(() => {
      server.close();
      rmSync(directory, { recursive: true, force: true });
    });

    const client = startServer(argsOf({ socket: path, session: 'ses_1', token: 'token' }));

    expect(await client.request('tools/list')).toMatchObject({ result: { tools: [SKILL] } });

    expect(await client.request('tools/call', { name: 'skill' })).toEqual({
      jsonrpc: '2.0',
      id: 2,
      result: {
        content: [
          { type: 'text', text: 'ok' },
          { type: 'image', data: 'AA', mimeType: 'image/png' },
        ],
      },
    });
  });
});
