import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import type { AgyClient, AgyClientHandlers } from '../../../src/acp/client/client.types.ts';
import type { AgyProcessOptions } from '../../../src/agy/process/process.types.ts';
import type { NewSessionResponse } from '@agentclientprotocol/sdk';

const SCRIPT = fileURLToPath(new URL('./smoke.ts', import.meta.url));
const SERVER = new URL('../../../tests/fixtures/fake-agy.ts', import.meta.url);

const { close, closeSession, kill, newSession, spawnAgy } = vi.hoisted(() => ({
  close: vi.fn<AgyClient['close']>(),
  closeSession: vi.fn<AgyClient['closeSession']>(),
  kill: vi.fn<() => void>(),
  newSession: vi.fn<(handlers: AgyClientHandlers) => Promise<NewSessionResponse>>(),
  spawnAgy: vi.fn<(options: AgyProcessOptions) => { stream: object; kill: () => void }>(),
}));

vi.mock('../../../src/agy/process/process.ts', () => ({ DEFAULT_AGY_ARGS: ['acp'], spawnAgy }));
vi.mock('../../../src/acp/client/client.ts', () => ({
  connectAgyClient: (_stream: unknown, handlers: AgyClientHandlers) =>
    Promise.resolve({
      agent: { protocolVersion: 1, authMethods: [{ id: 'local' }] },
      close,
      closeSession,
      newSession: () => newSession(handlers),
    }),
}));

beforeEach(() => {
  vi.resetModules();
  spawnAgy.mockReturnValue({ stream: {}, kill });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe('smoke', () => {
  it('only reports authentication methods and protocol by default', async () => {
    vi.spyOn(process, 'argv', 'get').mockReturnValue(['node', SCRIPT]);

    await import('./smoke.ts');

    expect(spawnAgy).toHaveBeenCalledWith(expect.objectContaining({ command: 'agy' }));
    expect(console.log).toHaveBeenCalledWith(JSON.stringify({ protocolVersion: 1, authMethods: ['local'] }, null, 2));
    expect(newSession).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
    expect(kill).toHaveBeenCalledOnce();
  });

  it('declines permissions, reports modes and settings and summarizes duplicate updates once', async () => {
    vi.spyOn(process, 'argv', 'get').mockReturnValue(['node', SCRIPT, '--session']);

    newSession.mockImplementation(async (handlers) => {
      const sessionId = 'probe';

      const permission = await handlers.requestPermission(
        { sessionId, toolCall: { toolCallId: 'call' }, options: [] },
        new AbortController().signal,
      );

      expect(permission).toEqual({ outcome: { outcome: 'cancelled' } });

      for (const currentModeId of ['plan', 'build']) {
        handlers.onSessionUpdate({ sessionId, update: { sessionUpdate: 'current_mode_update', currentModeId } });
      }

      return {
        sessionId,
        modes: { currentModeId: 'build', availableModes: [{ id: 'build', name: 'Build' }] },
        configOptions: [
          { type: 'boolean', id: 'auto', name: 'Auto', currentValue: false },
          { type: 'select', id: 'model', name: 'Model', currentValue: 'local', options: [{ name: 'Local', value: 'local' }] },
        ],
      };
    });

    await import('./smoke.ts');

    const report = JSON.parse(String(vi.mocked(console.log).mock.calls[1]?.[0]));

    expect(report).toEqual({
      sessionId: 'probe',
      models: [{ id: 'local', name: 'Local', thoughtLevels: [] }],
      modes: ['build'],
      configOptions: [
        { id: 'auto', name: 'Auto', current: false },
        { id: 'model', name: 'Model', current: 'local', values: [{ name: 'Local', value: 'local' }] },
      ],
    });
    expect(console.log).toHaveBeenCalledWith('updates seen:', 'current_mode_update');
    expect(closeSession).toHaveBeenCalledWith({ sessionId: 'probe' });
    expect(kill).toHaveBeenCalledOnce();
  });

  it('reports an idle session even without optional settings', async () => {
    vi.spyOn(process, 'argv', 'get').mockReturnValue(['node', SCRIPT, '--session']);
    newSession.mockResolvedValue({ sessionId: 'idle' });

    await import('./smoke.ts');

    expect(console.log).toHaveBeenCalledWith('updates seen:', 'none');
    expect(closeSession).toHaveBeenCalledWith({ sessionId: 'idle' });
  });

  it('stops the server when session creation fails', async () => {
    vi.spyOn(process, 'argv', 'get').mockReturnValue(['node', SCRIPT, '--session']);
    newSession.mockRejectedValue(new Error('session refused'));

    await expect(import('./smoke.ts')).rejects.toThrow('session refused');
    expect(closeSession).not.toHaveBeenCalled();
    expect(kill).toHaveBeenCalledOnce();
  });

  it('reports the selected ACP server and only opens a session with --session', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'agy-smoke-'));
    const command = join(cwd, 'fake-agy.mjs');

    try {
      writeFileSync(command, `#!/usr/bin/env node\nimport ${JSON.stringify(SERVER.href)};\n`, { mode: 0o700 });

      const args = [SCRIPT, '--agy', command];

      const options = { cwd, encoding: 'utf8', timeout: 10_000 } as const;

      const info = execFileSync(process.execPath, args, options);

      expect(JSON.parse(info)).toMatchObject({ agentInfo: { name: 'Fake ACP Server' }, protocolVersion: 1 });
      expect(info).not.toContain('sessionId');

      const session = execFileSync(process.execPath, [...args, '--session'], options);

      expect(session).toContain('"sessionId": "fake-session-');
      expect(session).toContain('"current": "gemini-4-neon"');
      expect(session).toContain('"id": "thought_level"');
    } finally {
      rmSync(cwd, { force: true, recursive: true });
    }
  });
});
