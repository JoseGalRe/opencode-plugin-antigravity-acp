import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

import { DEFAULT_AGY_ARGS } from '../process/process.ts';

import { createAgyRuntime, parseSessionUsage } from './runtime.ts';

import type { AgyRuntime, AgySession, RequestPermission } from './runtime.types.ts';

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

async function answerOf(session: AgySession, text: string): Promise<string> {
  const chunks: string[] = [];

  await session.prompt([{ type: 'text', text }], (update) => {
    if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
      chunks.push(update.content.text);
    }
  });

  return chunks.join('');
}

describe('createAgyRuntime edge cases', () => {
  it('does not dispatch a continuation cancelled before the prompt is sent', async () => {
    const { agy } = createRuntime(process.execPath, [FAKE_AGY, ...DEFAULT_AGY_ARGS]);

    const session = await agy.session('ses_skip', DIRECTORY, refuse);
    const controller = new AbortController();
    const update = vi.fn<Parameters<AgySession['prompt']>[1]>();
    const prompt = session.prompt([{ type: 'text', text: 'continue' }], update, controller.signal);

    controller.abort(new Error('stopped'));

    await expect(prompt).rejects.toThrow('stopped');
    expect(update).not.toHaveBeenCalled();
  });

  it('does not restore a removed thinking level when recovering a model without a selector', async () => {
    const { agy } = createRuntime(process.execPath, [FAKE_AGY, ...DEFAULT_AGY_ARGS]);

    const session = await agy.session('ses_no_level', DIRECTORY, refuse);

    await session.configure('model', 'gpt-oss-120b-medium');
    await answerOf(session, 'drop-session');

    expect(await answerOf(session, 'again')).toBe('echo: again ({"model":"gpt-oss-120b-medium"})');
  });

  it('honors an explicit level even when a model switch changed its default, including after a resume', async () => {
    const { agy } = createRuntime(process.execPath, [FAKE_AGY, ...DEFAULT_AGY_ARGS]);

    const session = await agy.session('ses_effort', DIRECTORY, refuse);

    await session.configure('model', 'gemini-3.8-flash');
    expect(await answerOf(session, 'default')).toContain('"thought_level":"low"');

    await session.configure('thought_level', 'high');
    expect(await answerOf(session, 'explicit')).toContain('"thought_level":"high"');

    await answerOf(session, 'drop-session');
    expect(await answerOf(session, 'resume')).toContain('"thought_level":"high"');
  });

  it('ignores an incomplete report and stops querying when the server withdraws usage', async () => {
    const { agy } = createRuntime(process.execPath, [FAKE_AGY, ...DEFAULT_AGY_ARGS]);

    const session = await agy.session('ses_cancel_usage', DIRECTORY, refuse);
    const signal = new AbortController().signal;

    await vi.waitFor(async () => expect(await session.usage?.(signal)).toBeDefined());
    await session.configure('model', 'gemini-3.8-flash');
    expect(await session.usage?.(signal)).toBeUndefined();

    await session.configure('model', 'gemini-4-neon');
    expect(await session.usage?.(signal)).toBeUndefined();
  });

  it('shares an advertised session read, keeps it out of turns and declines it after close', async () => {
    const { agy } = createRuntime(process.execPath, [FAKE_AGY, ...DEFAULT_AGY_ARGS]);

    const session = await agy.session('ses_usage', DIRECTORY, refuse);
    const signal = new AbortController().signal;

    await vi.waitFor(async () => expect(await session.usage?.(signal)).toMatchObject({ total: 2456 }));

    const read = session.usage?.(signal);

    expect(session.usage?.(signal)).toBe(read);

    const answer = answerOf(session, 'hello');

    await expect(read).resolves.toEqual({ used: 125, size: 1000, total: 2456 });
    expect(await answer).not.toContain('Total tokens');
    expect(await session.usage?.(AbortSignal.abort())).toBeUndefined();

    await answerOf(session, 'lose-session');
    await expect(session.usage?.(signal)).resolves.toBeUndefined();

    await agy.forget('ses_usage');
    expect(await session.usage?.(signal)).toBeUndefined();
  });

  it('rejects unknown or invalid session reports rather than reporting zero', () => {
    expect(parseSessionUsage('### Session\r\n- Context: 30 / 1000 tokens (3.0%)\r\n- Total tokens: 120')).toEqual({
      used: 30,
      size: 1000,
      total: 120,
    });

    expect(parseSessionUsage('### Quota\n- Total tokens: 30')).toBeUndefined();
    expect(parseSessionUsage('### Session\n- Context: 0 / 0 tokens (0%)\n- Total tokens: 0')).toBeUndefined();
  });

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

  it('says whether agy takes audio, video and PDF embedded, from its prompt capabilities', async () => {
    const { agy } = createRuntime(process.execPath, [FAKE_AGY, ...DEFAULT_AGY_ARGS]);

    await expect(agy.embedsMedia()).resolves.toBe(true);

    const older = createAgyRuntime({
      process: {
        command: process.execPath,
        args: [FAKE_AGY, ...DEFAULT_AGY_ARGS],
        cwd: DIRECTORY,
        extraEnv: { FAKE_AGY_NO_APPEND: '1' },
      },
      log: () => {},
      idleTimeout: 0,
    });

    try {
      await expect(older.embedsMedia()).resolves.toBe(false);
    } finally {
      await older.dispose();
    }
  });

  it('never copies discarded turns from a server that only forks whole conversations', async () => {
    runtime = createAgyRuntime({
      process: {
        command: process.execPath,
        args: [FAKE_AGY, ...DEFAULT_AGY_ARGS],
        cwd: DIRECTORY,
        extraEnv: { FAKE_AGY_VERSION: '1.5.27' },
      },
      log: () => {},
      idleTimeout: 0,
    });

    const parent = await runtime.session('ses_parent', DIRECTORY, refuse);

    await answerOf(parent, 'kept');
    await answerOf(parent, 'discarded');

    const child = await runtime.session('ses_child', DIRECTORY, refuse, undefined, [], undefined, {
      sessionId: parent.id,
      messageId: 'step-1',
    });

    expect(await answerOf(child, 'show-fork')).toBe('forked from: none');
  });

  it('forks the session it is given when it has none to resume, and starts a new one when it cannot fork', async () => {
    const { agy, logs } = createRuntime(process.execPath, [FAKE_AGY, ...DEFAULT_AGY_ARGS]);

    const parent = await agy.session('ses_parent', DIRECTORY, refuse);
    const child = await agy.session('ses_child', DIRECTORY, refuse, undefined, [], undefined, { sessionId: parent.id });

    expect(await answerOf(child, 'show-fork')).toBe(`forked from: ${parent.id}`);

    // Cut after the parent's first turn (`step-1`).
    await answerOf(parent, 'hello');

    const cut = await agy.session('ses_cut', DIRECTORY, refuse, undefined, [], undefined, {
      sessionId: parent.id,
      messageId: 'step-1',
    });

    expect(await answerOf(cut, 'show-fork')).toBe(`forked from: ${parent.id} at step-1`);

    const unknown = await agy.session('ses_unknown', DIRECTORY, refuse, undefined, [], undefined, {
      sessionId: parent.id,
      messageId: 'step-9',
    });

    expect(await answerOf(unknown, 'show-fork')).toBe('forked from: none');

    const lost = await agy.session('ses_lost', DIRECTORY, refuse, undefined, [], undefined, { sessionId: 'gone-1' });

    expect(await answerOf(lost, 'show-fork')).toBe('forked from: none');
    expect(logs.filter((line) => line === 'could not fork agy session; starting a new one')).toHaveLength(2);

    const older = createAgyRuntime({
      process: {
        command: process.execPath,
        args: [FAKE_AGY, ...DEFAULT_AGY_ARGS],
        cwd: DIRECTORY,
        extraEnv: { FAKE_AGY_NO_APPEND: '1' },
      },
      log: () => {},
      idleTimeout: 0,
    });

    try {
      const unforked = await older.session('ses_old', DIRECTORY, refuse, undefined, [], undefined, { sessionId: parent.id });

      expect(await answerOf(unforked, 'show-fork')).toBe('forked from: none');
    } finally {
      await older.dispose();
    }
  });

  it('resumes a session agy no longer has open, with its options, and sends the request again once', async () => {
    const { agy, logs } = createRuntime(process.execPath, [FAKE_AGY, ...DEFAULT_AGY_ARGS]);

    const session = await agy.session('ses_dropped', DIRECTORY, refuse);

    await session.configure('model', 'claude-opus-5-5');

    // agy lets go of the session after this turn, and forgets its options.
    await answerOf(session, 'drop-session');

    expect(await answerOf(session, 'hello')).toContain('"model":"claude-opus-5-5"');
    expect(logs).toContain('agy no longer had the session open; resuming it');

    await answerOf(session, 'drop-session');
    await session.configure('thought_level', 'low');

    expect(await answerOf(session, 'again')).toContain('"thought_level":"low"');

    // A session agy cannot bring back fails as before, on the second try.
    await answerOf(session, 'lose-session');

    await expect(answerOf(session, 'hello')).rejects.toThrow('Session not found');

    // Any other failure is not retried.
    const other = await agy.session('ses_other', DIRECTORY, refuse);

    await agy.dispose();

    await expect(answerOf(other, 'hello')).rejects.toThrow('ACP connection closed');
    expect(logs.filter((line) => line === 'agy no longer had the session open; resuming it')).toHaveLength(3);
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

    // A `session/close` agy refuses (this server has none) is logged; the session is forgotten all the same.
    await agy.forget('ses_inline_1');

    expect(agy.existing('ses_inline_1')).toBeUndefined();
    expect(logs).toContain('could not close the agy session');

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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Starts a turn that waits on its permission request until `allow` runs: it keeps `agy` busy, so only sessions go idle.
 */
async function busyTurn(agy: AgyRuntime): Promise<{ allow: () => void; turn: Promise<unknown> }> {
  let answer: (() => void) | undefined;

  const waiting: RequestPermission = () =>
    new Promise((resolve) => {
      answer = () => resolve({ outcome: { outcome: 'cancelled' } });
    });

  const session = await agy.session('ses_busy', DIRECTORY, waiting);
  const turn = session.prompt([{ type: 'text', text: 'permission' }], () => {});

  await vi.waitFor(() => expect(answer).toBeDefined());

  return { allow: () => answer?.(), turn };
}

describe('createAgyRuntime session lifetime', () => {
  it('closes a session idle on its own while agy runs another, and resumes it on its next turn', async () => {
    const { agy, logs } = createRuntime(process.execPath, [FAKE_AGY, ...DEFAULT_AGY_ARGS], 200);

    const idle = await agy.session('ses_idle', DIRECTORY, refuse);

    await idle.prompt([{ type: 'text', text: 'push-title idle' }], () => {});
    expect(await idle.title()).toBe('Agy: push-title idle');

    const { allow, turn } = await busyTurn(agy);

    const busy = await agy.existing('ses_busy');

    expect(await busy?.usage?.(new AbortController().signal)).toBeUndefined();

    await vi.waitFor(() => expect(agy.existing('ses_idle')).toBeUndefined(), { timeout: 2_000 });

    expect(logs).toContain('agy session idle; closing it');
    expect(agy.existing('ses_busy')).toBeDefined();

    allow();
    await turn;

    const resumed = await agy.session('ses_idle', DIRECTORY, refuse);

    expect(resumed.id).toBe(idle.id);

    // `session/close` reached agy: the resumed session has lost the title the closed one had in this process.
    expect(await resumed.title()).toBeUndefined();
    expect(logs).not.toContain('agy acp idle; closing process');
  });

  it('restarts the idle close of a session each time a turn asks for it', async () => {
    const { agy } = createRuntime(process.execPath, [FAKE_AGY, ...DEFAULT_AGY_ARGS], 300);

    const { allow, turn } = await busyTurn(agy);

    await agy.session('ses_watched', DIRECTORY, refuse);
    await sleep(200);

    await agy.session('ses_watched', DIRECTORY, refuse);
    await sleep(200);

    // Without the second request it would have closed 300 ms after it opened.
    expect(agy.existing('ses_watched')).toBeDefined();

    await vi.waitFor(() => expect(agy.existing('ses_watched')).toBeUndefined(), { timeout: 2_000 });

    allow();
    await turn;
  });

  it('closes a session forgotten twice once, and reopens it as a new session after the close', async () => {
    const { agy } = createRuntime(process.execPath, [FAKE_AGY, ...DEFAULT_AGY_ARGS]);

    const first = await agy.session('ses_gone', DIRECTORY, refuse);
    const forgotten = Promise.all([agy.forget('ses_gone'), agy.forget('ses_gone')]);
    const reopened = await agy.session('ses_gone', DIRECTORY, refuse);

    await forgotten;

    expect(reopened.id).not.toBe(first.id);
    expect(agy.existing('ses_gone')).toBeDefined();

    // Forgotten again while it is still closing and reopening: each close ends, and the last one leaves it closed.
    const closingAgain = agy.forget('ses_gone');
    const reopening = agy.session('ses_gone', DIRECTORY, refuse);
    const closingLast = agy.forget('ses_gone');

    await Promise.all([closingAgain, reopening, closingLast]);

    expect(agy.existing('ses_gone')).toBeUndefined();

    // The in-flight open did not re-record its ID after the forget: opening again starts a fresh session.
    const fresh = await agy.session('ses_gone', DIRECTORY, refuse);

    expect(fresh.id).not.toBe((await reopening).id);
  });

  it('does not arm an idle close for a call on a closed session handle', async () => {
    const { agy, logs } = createRuntime(process.execPath, [FAKE_AGY, ...DEFAULT_AGY_ARGS], 150);

    const { allow, turn } = await busyTurn(agy);
    const closed = await agy.session('ses_stale', DIRECTORY, refuse);

    await agy.forget('ses_stale');
    await closed.title();

    await sleep(250);

    expect(logs).not.toContain('agy session idle; closing it');

    allow();
    await turn;
  });

  it('logs nothing for a close cut short by agy ending', async () => {
    const { agy, logs } = createRuntime(process.execPath, [FAKE_AGY, ...DEFAULT_AGY_ARGS]);

    await agy.session('ses_cut', DIRECTORY, refuse);

    const forgotten = agy.forget('ses_cut');

    await agy.dispose();
    await forgotten;

    expect(logs).not.toContain('could not close the agy session');
  });
});
