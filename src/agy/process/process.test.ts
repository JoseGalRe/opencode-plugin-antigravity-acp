import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vite-plus/test';

import { connectAgyClient } from '../../acp/client/client.ts';

import { DEFAULT_AGY_ARGS, spawnAgy } from './process.ts';

vi.mock('node:child_process', { spy: true });

const FAKE_AGY = fileURLToPath(new URL('../../../tests/fixtures/fake-agy.ts', import.meta.url));

describe('spawnAgy', () => {
  it('runs an ACP server over the subprocess’s stdio, in the given directory', async () => {
    let stderr = '';

    const cwd = realpathSync(tmpdir());

    const agy = spawnAgy({
      command: process.execPath,
      args: [FAKE_AGY, ...DEFAULT_AGY_ARGS],
      cwd,
      onStderr: (text) => {
        stderr += text;
      },
    });

    expect(spawn).toHaveBeenCalledWith(
      process.execPath,
      [FAKE_AGY, ...DEFAULT_AGY_ARGS],
      expect.objectContaining({ cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }),
    );

    const chunks: string[] = [];

    const acp = await connectAgyClient(agy.stream, {
      onSessionUpdate: ({ update }) => {
        if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
          chunks.push(update.content.text);
        }
      },
      requestPermission: () => Promise.resolve({ outcome: { outcome: 'cancelled' } }),
    });

    expect(acp.agent._meta).toEqual({ args: ['acp', '--disable-telemetry'], cwd });

    const { sessionId } = await acp.newSession({ cwd, mcpServers: [] });

    const response = await acp.prompt({ sessionId, prompt: [{ type: 'text', text: 'ping' }] });

    expect(response.stopReason).toBe('end_turn');
    expect(chunks[0]).toBe('echo: ping');

    acp.close();
    agy.kill();

    await expect(agy.exited).resolves.toMatchObject({ signal: 'SIGTERM' });
    expect(stderr).toContain('fake-agy started with: acp --disable-telemetry');

    // Killing an already exited process is a no-op.
    agy.kill();
  });

  it('rejects `exited` when the command cannot start', async () => {
    const agy = spawnAgy({ command: '/nonexistent/agy', args: [...DEFAULT_AGY_ARGS], cwd: tmpdir() });

    await expect(agy.exited).rejects.toThrow(/ENOENT/);
  });
});
