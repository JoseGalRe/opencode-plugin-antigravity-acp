import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vite-plus/test';

import { DEFAULT_AGY_ARGS } from '../process/process.ts';

import { createAgyRuntime } from './runtime.ts';

import type { AgyRuntime, RequestPermission } from './runtime.types.ts';

const FAKE_AGY = fileURLToPath(new URL('../../../tests/fixtures/fake-agy.ts', import.meta.url));

const DIRECTORY = realpathSync(tmpdir());

const refuse: RequestPermission = () => Promise.resolve({ outcome: { outcome: 'cancelled' } });

let runtime: AgyRuntime | undefined;

afterEach(async () => {
  await runtime?.dispose();
  runtime = undefined;
});

function createRuntime(command: string, args: readonly string[], idleTimeout = 0): { agy: AgyRuntime; logs: string[] } {
  const logs: string[] = [];

  runtime = createAgyRuntime({
    process: { command, args, cwd: DIRECTORY },
    log: (message) => logs.push(message),
    idleTimeout,
  });

  return { agy: runtime, logs };
}

describe('createAgyRuntime edge cases', () => {
  it('clears failed connection, catalog and session state when agy cannot start', async () => {
    const { agy, logs } = createRuntime('/nonexistent/agy', [...DEFAULT_AGY_ARGS]);

    await expect(agy.catalog()).rejects.toThrow(/ENOENT|closed/);
    await expect(agy.session('ses_fail', DIRECTORY, refuse)).rejects.toThrow(/ENOENT|closed/);

    expect(agy.existing('ses_fail')).toBeUndefined();
    expect(logs).toContain('agy acp could not start');
  });

  it('disposes cleanly even while a failing start is in flight', async () => {
    const { agy } = createRuntime(process.execPath, ['-e', 'process.exit(1)']);
    const pending = agy.catalog();

    await agy.dispose();
    await expect(pending).rejects.toThrow(/closed|Connection/);
  });

  it('forgets open and unknown sessions, and skips redundant configure calls', async () => {
    const { agy } = createRuntime(process.execPath, [FAKE_AGY, ...DEFAULT_AGY_ARGS], 5_000);

    // Forgetting an unknown session or when no connection exists is a no-op.
    await agy.forget('ses_missing');

    const [first] = await Promise.all([agy.session('ses_1', DIRECTORY, refuse), agy.session('ses_2', DIRECTORY, refuse)]);

    // Configuring with the value the session already has is a no-op.
    await first.configure('model', 'gemini-4-neon');

    expect(agy.existing('ses_1')).toBeDefined();

    await agy.forget('ses_1');
    expect(agy.existing('ses_1')).toBeUndefined();

    // Forgetting a session that is no longer open is a no-op.
    await agy.forget('ses_1');
    await agy.forget('ses_2');
  });

  it('resets state when agy exits unexpectedly and handles updates/permissions without an owner', async () => {
    const sdkUrl = import.meta.resolve('@agentclientprotocol/sdk');

    // A tiny inline ACP server that exercises non-select configOptions, omitted configOptions, a failing session/new,
    // overlapping prompts, a permission request for an unknown session, and an unexpected exit.
    const inlineServer = `
      import { Readable, Writable } from 'node:stream';
      import { agent, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(sdkUrl)};

      const stream = ndJsonStream(
        Writable.toWeb(process.stdout),
        Readable.toWeb(process.stdin),
      );

      let newCalls = 0;
      let promptCalls = 0;

      agent()
        .onRequest('initialize', () => ({ protocolVersion: PROTOCOL_VERSION }))
        .onRequest('session/new', () => {
          newCalls += 1;

          if (newCalls === 1) {
            return {
              sessionId: 'inline-1',
              configOptions: [{ id: 'flag', name: 'Flag', type: 'boolean', currentValue: false }],
            };
          }

          if (newCalls === 2) {
            return { sessionId: 'inline-2' };
          }

          throw new Error('session/new rejected');
        })
        .onRequest('session/prompt', async ({ client }) => {
          promptCalls += 1;

          if (promptCalls === 1) {
            await new Promise((resolve) => setTimeout(resolve, 40));
            return { stopReason: 'end_turn' };
          }

          if (promptCalls === 2) {
            return { stopReason: 'end_turn' };
          }

          const outcome = await client.request('session/request_permission', {
            sessionId: 'unknown-session',
            toolCall: { toolCallId: 't1', title: 'orphan' },
            options: [{ optionId: 'yes', name: 'Yes', kind: 'allow_once' }],
          });
          setTimeout(() => process.exit(0), 20);
          return { stopReason: outcome.outcome.outcome === 'cancelled' ? 'end_turn' : 'refusal' };
        })
        .connect(stream);
    `;

    const { agy, logs } = createRuntime(process.execPath, ['--input-type=module', '-e', inlineServer]);
    const first = await agy.session('ses_inline_1', DIRECTORY, refuse);
    const second = await agy.session('ses_inline_2', DIRECTORY, refuse);

    // session/new failing after connect removes the failed promise from the sessions map.
    await expect(agy.session('ses_inline_fail', DIRECTORY, refuse)).rejects.toThrow('Internal error');
    expect(agy.existing('ses_inline_fail')).toBeUndefined();

    // Overlapping prompts on the same session: the second replaces the listener before the first finishes.
    const [p1, p2] = await Promise.all([
      first.prompt([{ type: 'text', text: 'slow' }], () => {}),
      first.prompt([{ type: 'text', text: 'fast' }], () => {}),
    ]);

    expect(p1.stopReason).toBe('end_turn');
    expect(p2.stopReason).toBe('end_turn');

    const response = await second.prompt([{ type: 'text', text: 'go' }], () => {});

    expect(response.stopReason).toBe('end_turn');

    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(agy.existing('ses_inline_2')).toBeUndefined();
    expect(logs).toContain('agy acp exited');
  });

  it('reads session titles from session/list and forwards session_info_update notifications to watchTitles', async () => {
    const { agy } = createRuntime(process.execPath, [FAKE_AGY]);

    const seen: Array<{ sessionID: string; title: string }> = [];
    const stop = agy.watchTitles((sessionID, title) => {
      seen.push({ sessionID, title });
    });

    const session = await agy.session('ses_title', DIRECTORY, refuse);

    expect(await session.title()).toBeUndefined();

    await session.prompt([{ type: 'text', text: 'blank-title ignored' }], () => {});
    expect(seen).toEqual([]);

    await session.prompt([{ type: 'text', text: 'push-title hello' }], () => {});

    expect(seen).toEqual([{ sessionID: 'ses_title', title: 'Agy: push-title hello' }]);
    expect(await session.title()).toBe('Agy: push-title hello');

    stop();

    const second = await agy.session('ses_title_2', DIRECTORY, refuse);

    await second.prompt([{ type: 'text', text: 'push-title again' }], () => {});

    expect(seen).toHaveLength(1);
    expect(await second.title()).toBe('Agy: push-title again');
  });
});
