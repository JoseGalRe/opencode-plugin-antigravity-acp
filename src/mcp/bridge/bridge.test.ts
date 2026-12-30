import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createConnection, Server } from 'node:net';
import os, { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

import { createToolBridge } from './bridge.ts';

import type { IncomingCall, ToolBridge } from './bridge.types.ts';
import type { Socket } from 'node:net';

const LAUNCH = {
  command: 'node',
  args: ['/plugin/index.js'],
};

const SKILL = {
  name: 'skill',
  description: 'Load a skill',
  inputSchema: {
    type: 'object',
  },
};

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }

  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function bridgeWith(onCall: (call: IncomingCall) => void = () => {}, log: (message: string) => void = () => {}): ToolBridge {
  const bridge = createToolBridge({ launch: LAUNCH, onCall, log });

  cleanups.push(() => bridge.dispose());

  return bridge;
}

function tokenOf(bridge: ToolBridge): string {
  const { args } = bridge.server('ses_1');

  return args[args.indexOf('--token') + 1] ?? '';
}

async function connect(path: string): Promise<{ socket: Socket; lines: AsyncIterator<string> }> {
  const socket = createConnection(path);

  await new Promise<void>((resolve) => socket.once('connect', resolve));

  cleanups.push(() => {
    socket.destroy();
  });

  return { socket, lines: createInterface({ input: socket })[Symbol.asyncIterator]() };
}

describe('createToolBridge', () => {
  it('names the MCP server for a session in its arguments, with a random token', async () => {
    const bridge = bridgeWith();

    expect(() => bridge.server('ses_1')).toThrow('has not started');

    const path = await bridge.start();

    expect(await bridge.start()).toBe(path);

    expect(bridge.server('ses_1')).toEqual({
      name: 'opencode',
      command: 'node',
      args: [
        '/plugin/index.js',
        '--antigravity-acp-bridge',
        '--socket',
        path,
        '--session',
        'ses_1',
        '--token',
        expect.stringMatching(/^[0-9a-f]{64}$/),
      ],
      env: [],
    });

    const other = bridgeWith();

    await other.start();

    expect(tokenOf(other)).not.toBe(tokenOf(bridge));

    await bridge.dispose();
    await bridge.dispose();

    await expect(bridge.start()).rejects.toThrow('disposed');
  });

  it.skipIf(process.platform === 'win32')('limits the Unix socket to its owner and removes the directory', async () => {
    const bridge = bridgeWith();
    const path = await bridge.start();

    expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);

    await bridge.dispose();

    expect(existsSync(dirname(path))).toBe(false);
  });

  it('uses a fresh local named pipe on Windows, even without a temporary directory', async () => {
    // On Unix, Node treats the pipe name as a relative socket path. Close it before the test returns.
    vi.spyOn(os, 'platform').mockReturnValue('win32');
    vi.stubEnv('TMPDIR', '/nonexistent/antigravity-test');

    const before = process.listeners('exit');
    const bridge = bridgeWith();
    const other = bridgeWith();
    const path = await bridge.start();

    expect(path).toMatch(/^\\\\\.\\pipe\\antigravity-acp-[0-9a-f]{32}$/);
    expect(bridge.server('ses_1').args).toContain(path);
    expect(await other.start()).not.toBe(path);
    expect(process.listeners('exit')).toEqual(before);

    bridge.setTools('ses_1', [SKILL]);

    const { socket, lines } = await connect(path);

    socket.write(`${JSON.stringify({ type: 'list', id: 1, session: 'ses_1', token: tokenOf(bridge) })}\n`);

    expect(JSON.parse(String((await lines.next()).value))).toEqual({ type: 'result', id: 1, result: { tools: [SKILL] } });

    await bridge.dispose();

    await other.dispose();
  });

  it('retries a failed Windows pipe without registering directory cleanup', async () => {
    vi.spyOn(os, 'platform').mockReturnValue('win32');
    vi.spyOn(Server.prototype, 'listen').mockImplementationOnce(function (this: Server) {
      this.emit('error', new Error('pipe unavailable'));

      return this;
    });

    const bridge = bridgeWith();

    await expect(bridge.start()).rejects.toThrow('pipe unavailable');
    await expect(bridge.start()).resolves.toMatch(/^\\\\\.\\pipe\\/);
  });

  it('records the tools a session offers, also an empty list', () => {
    const bridge = bridgeWith();

    expect(bridge.offered('ses_1')).toEqual(new Set());

    bridge.setTools('ses_1', [SKILL]);

    expect(bridge.offered('ses_1')).toEqual(new Set(['skill']));

    bridge.setTools('ses_1', []);

    expect(bridge.offered('ses_1')).toEqual(new Set());
  });

  it('disposes without having started', async () => {
    const bridge = bridgeWith();

    await bridge.dispose();

    await expect(bridge.start()).rejects.toThrow('disposed');
  });

  it.skipIf(process.platform === 'win32')('retries a start that failed, and disposes after one', async () => {
    const missing = join(mkdtempSync(join(tmpdir(), 'bridge-tmp-')), 'gone');

    cleanups.push(() => rmSync(dirname(missing), { recursive: true, force: true }));
    vi.stubEnv('TMPDIR', missing);

    const bridge = bridgeWith();

    await expect(bridge.start()).rejects.toThrow('ENOENT');

    vi.unstubAllEnvs();

    expect(await bridge.start()).toMatch(/bridge\.sock$/);

    const failed = bridgeWith();

    vi.stubEnv('TMPDIR', missing);

    // Disposed while the failing start is still under way.
    const starting = failed.start();

    await failed.dispose();

    await expect(starting).rejects.toThrow('ENOENT');
  });

  it.skipIf(process.platform === 'win32')('leaves no directory behind when it cannot listen', async () => {
    // A socket path longer than Unix sockets allow: the directory is made, listening fails.
    const long = mkdtempSync(join(tmpdir(), `bridge-${'x'.repeat(120)}-`));

    cleanups.push(() => rmSync(long, { recursive: true, force: true }));
    vi.stubEnv('TMPDIR', long);

    await expect(bridgeWith().start()).rejects.toThrow('EINVAL');

    expect(readdirSync(long)).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('removes its directory if the process exits without dispose', async () => {
    const before = new Set(process.listeners('exit'));
    const bridge = bridgeWith();
    const path = await bridge.start();

    const added = process.listeners('exit').filter((listener) => !before.has(listener));

    expect(added).toHaveLength(1);

    added[0]?.(0);

    expect(existsSync(dirname(path))).toBe(false);

    await bridge.dispose();

    expect(process.listeners('exit')).not.toContain(added[0]);
  });

  it('drops a connection whose messages are malformed or carry no valid token', async () => {
    const logged: string[] = [];
    const calls: IncomingCall[] = [];

    const bridge = bridgeWith(
      (call) => calls.push(call),
      (message) => logged.push(message),
    );

    bridge.setTools('ses_1', [SKILL]);

    const path = await bridge.start();
    const token = tokenOf(bridge);

    for (const line of [
      'nope',
      'null',
      JSON.stringify({ type: 'list', id: 1, session: 'ses_1' }),
      JSON.stringify({ type: 'call', id: 1, session: 'ses_1', name: 'skill', token: 'forged' }),
      JSON.stringify({ type: 'list', id: 1, token }),
      JSON.stringify({ type: 'call', id: 1, session: 'ses_1', token }),
      JSON.stringify({ type: 'other', id: 1, session: 'ses_1', token }),
    ]) {
      const { socket } = await connect(path);
      const closed = new Promise((resolve) => socket.once('close', resolve));

      socket.write(`${line}\n`);
      await closed;
    }

    expect(calls).toEqual([]);
    expect(logged).toHaveLength(7);

    const { socket, lines } = await connect(path);

    socket.write(`${JSON.stringify({ type: 'list', id: 3, session: 'ses_1', token })}\n`);

    expect(JSON.parse(String((await lines.next()).value))).toEqual({ type: 'result', id: 3, result: { tools: [SKILL] } });
  });

  it('lists what describe makes of the session’s tools, and the tools as recorded when it fails', async () => {
    const logged: string[] = [];

    let failing = false;

    const bridge = createToolBridge({
      launch: LAUNCH,
      onCall: () => {},
      describe: async (sessionID, tools) => {
        if (failing) {
          throw new Error('registry down');
        }

        return tools.map((tool) => ({ ...tool, description: `${tool.description} for ${sessionID}` }));
      },
      log: (message) => logged.push(message),
    });

    cleanups.push(() => bridge.dispose());
    bridge.setTools('ses_1', [SKILL]);

    const { socket, lines } = await connect(await bridge.start());
    const token = tokenOf(bridge);

    socket.write(`${JSON.stringify({ type: 'list', id: 1, session: 'ses_1', token })}\n`);

    expect(JSON.parse(String((await lines.next()).value))).toEqual({
      type: 'result',
      id: 1,
      result: { tools: [{ ...SKILL, description: 'Load a skill for ses_1' }] },
    });

    failing = true;
    socket.write(`${JSON.stringify({ type: 'list', id: 2, session: 'ses_1', token })}\n`);

    expect(JSON.parse(String((await lines.next()).value))).toEqual({ type: 'result', id: 2, result: { tools: [SKILL] } });
    expect(logged).toEqual(['could not describe the bridged tools; listing them as offered']);
  });

  it('writes nothing when the server is gone before describe answers', async () => {
    const logged: string[] = [];

    const { promise: asked, resolve: onAsked } = Promise.withResolvers<void>();
    const { promise: release, resolve: answer } = Promise.withResolvers<void>();
    const { promise: described, resolve: onDescribed } = Promise.withResolvers<void>();

    const bridge = createToolBridge({
      launch: LAUNCH,
      onCall: () => {},
      describe: async (_sessionID, tools) => {
        onAsked();
        await release;
        setImmediate(onDescribed);

        return tools;
      },
      log: (message) => logged.push(message),
    });

    cleanups.push(() => bridge.dispose());

    const { socket } = await connect(await bridge.start());

    socket.write(`${JSON.stringify({ type: 'list', id: 1, session: 'ses_1', token: tokenOf(bridge) })}\n`);
    await asked;
    socket.destroy();

    // The plugin's end sees the close on its next turns of the event loop.
    await new Promise((resolve) => setTimeout(resolve, 100));
    answer();
    await described;

    expect(logged).toEqual([]);
  });

  it('logs a connection that fails', async () => {
    const logged: string[] = [];
    const bridge = bridgeWith(undefined, (message) => logged.push(message));
    const path = await bridge.start();
    const { socket } = await connect(path);

    // Answers to a peer that is gone fail with EPIPE.
    socket.write(`${JSON.stringify({ type: 'list', id: 1, session: 'ses_1', token: tokenOf(bridge) })}\n`.repeat(2_000));
    socket.destroy();

    await expect.poll(() => logged).toContain('bridge connection failed');
  });

  it('aborts the calls of a connection that closes, and drops their late answers', async () => {
    const calls: IncomingCall[] = [];
    const bridge = bridgeWith((call) => calls.push(call));

    bridge.setTools('ses_1', [SKILL]);

    const path = await bridge.start();
    const token = tokenOf(bridge);
    const { socket } = await connect(path);

    socket.write(`${JSON.stringify({ type: 'call', id: 1, session: 'ses_1', token, name: 'skill', arguments: 'bad' })}\n`);
    socket.write(`${JSON.stringify({ type: 'cancel', id: 9, token })}\n`);

    await expect.poll(() => calls.length).toBe(1);

    expect(calls[0]?.arguments).toEqual({});

    socket.destroy();

    await expect.poll(() => calls[0]?.signal.aborted).toBe(true);

    calls[0]?.respond({ content: [] });
  });
});
