// cspell: words AQID

import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

import { DEFAULT_AGY_ARGS } from '../../agy/process/process.ts';
import { createAgyRuntime } from '../../agy/runtime/runtime.ts';
import { answerPermission } from '../permission/permission.ts';
import { TOOLS_PROMPT, TOOLS_RULES } from '../tools/tools.types.ts';
import { createTurnRunner } from '../turn-runner/turn-runner.ts';

import { createLanguageModel } from './language-model.ts';
import { SESSION_HEADER, VARIANT_HEADER } from './language-model.types.ts';

import type { AgyRuntime, AgySession, RequestPermission } from '../../agy/runtime/runtime.types.ts';
import type { CallOptions, PromptMessage, StreamPart } from '../ai-sdk/ai-sdk.types.ts';
import type { AgyCatalog } from '../models/models.types.ts';
import type { RegistryTool, ToolRegistry, ToolResultOutput } from '../tools/tools.types.ts';
import type { CompactionRecovery, LanguageModelContext } from './language-model.types.ts';
import type { RequestPermissionRequest } from '@agentclientprotocol/sdk';

const FAKE_AGY = fileURLToPath(new URL('../../../tests/fixtures/fake-agy.ts', import.meta.url));
const MCP_BRIDGE = fileURLToPath(new URL('../../../tests/fixtures/mcp-bridge.ts', import.meta.url));

const DIRECTORY = realpathSync(tmpdir());

let runtime: AgyRuntime | undefined;

afterEach(async () => {
  await runtime?.dispose();
  runtime = undefined;
});

function startRuntime(
  overrides: {
    idleTimeout?: number;
    log?: (message: string, detail?: unknown) => void;
    bridge?: boolean;
    toolsPrompt?: boolean | string;
    catalogLimit?: number;
    extraEnv?: Record<string, string>;
  } = {},
): AgyRuntime {
  runtime = createAgyRuntime({
    process: {
      command: process.execPath,
      args: [FAKE_AGY, ...DEFAULT_AGY_ARGS],
      cwd: DIRECTORY,
      ...(overrides.extraEnv === undefined ? {} : { extraEnv: overrides.extraEnv }),
    },
    ...(overrides.toolsPrompt === undefined ? {} : { toolsPrompt: overrides.toolsPrompt }),
    ...(overrides.catalogLimit === undefined ? {} : { catalogLimit: overrides.catalogLimit }),
    log: overrides.log ?? (() => {}),
    ...(overrides.idleTimeout === undefined ? {} : { idleTimeout: overrides.idleTimeout }),
    ...(overrides.bridge ? { bridge: { command: process.execPath, args: [MCP_BRIDGE] }, turns: { settle: 50 } } : {}),
  });

  return runtime;
}

const slowPermission: RequestPermission = async () => {
  await new Promise((resolve) => setTimeout(resolve, 200));

  return { outcome: { outcome: 'selected', optionId: 'yes' } };
};

function permissions(decide: (request: RequestPermissionRequest, sessionID: string) => boolean): RequestPermission {
  return (request, sessionID) => {
    const optionId = decide(request, sessionID) ? 'yes' : 'no';

    return Promise.resolve({ outcome: { outcome: 'selected', optionId } });
  };
}

function modelContext(agy: AgyRuntime, overrides: Partial<LanguageModelContext> = {}): LanguageModelContext {
  return {
    runtime: agy,
    directory: DIRECTORY,
    tools: false,
    requestPermission: permissions(() => false),
    stageFile: () => Promise.reject(new Error('nothing should be staged')),
    onContextWindow: () => {},
    ...overrides,
  };
}

function call(text: string, headers: Record<string, string>): CallOptions {
  return { prompt: [{ role: 'user', content: [{ type: 'text', text }] }], headers };
}

async function collect(stream: ReadableStream<StreamPart>): Promise<StreamPart[]> {
  const parts: StreamPart[] = [];

  for await (const part of stream) {
    parts.push(part);
  }

  return parts;
}

function text(parts: readonly StreamPart[]): string {
  return parts.map((part) => (part.type === 'text-delta' ? part.delta : '')).join('');
}

describe('createAgyRuntime', () => {
  it('reads every model agy offers and the thinking levels; the plugin limits them', async () => {
    await expect(startRuntime().catalog()).resolves.toEqual({
      models: [
        { id: 'gemini-4-neon', name: 'Gemini 4 Neon', thoughtLevels: ['low', 'high', 'xhigh'] },
        { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', thoughtLevels: ['low', 'high'] },
        { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', thoughtLevels: ['low', 'high'] },
        { id: 'gpt-oss-120b-medium', name: 'GPT-OSS 120B (Medium)', thoughtLevels: [] },
      ],
    });
  });

  it('keeps one ACP session per OpenCode session', async () => {
    const agy = startRuntime();

    const [first, again, other] = await Promise.all([
      agy.session(
        'ses_a',
        DIRECTORY,
        permissions(() => false),
      ),
      agy.session(
        'ses_a',
        DIRECTORY,
        permissions(() => false),
      ),
      agy.session(
        'ses_b',
        DIRECTORY,
        permissions(() => false),
      ),
    ]);

    expect(again.id).toBe(first.id);
    expect(other.id).not.toBe(first.id);
  });

  it('announces the catalog each new session carries to its watchers', async () => {
    const agy = startRuntime();
    const heard: AgyCatalog[] = [];

    const stop = agy.watchCatalog((catalog) => heard.push(catalog));

    await agy.session(
      'ses_watch',
      DIRECTORY,
      permissions(() => false),
    );
    stop();
    await agy.session(
      'ses_after',
      DIRECTORY,
      permissions(() => false),
    );

    expect(heard).toHaveLength(1);

    expect(heard[0]?.models.map(({ id }) => id)).toEqual([
      'gemini-4-neon',
      'gemini-3.8-flash',
      'claude-opus-5-5',
      'gpt-oss-120b-medium',
    ]);
  });

  it('closes agy when idle and resumes the same ACP session on the next call', async () => {
    const logs: string[] = [];
    const agy = startRuntime({
      idleTimeout: 100,
      log: (message, detail) => logs.push(`${message}:${String(detail ?? '')}`),
    });

    const first = await agy.session(
      'ses_idle',
      DIRECTORY,
      permissions(() => false),
    );

    await new Promise((resolve) => setTimeout(resolve, 250));

    expect(agy.existing('ses_idle')).toBeUndefined();
    expect(logs.some((entry) => entry.startsWith('agy acp idle; closing process:'))).toBe(true);

    const resumed = await agy.session(
      'ses_idle',
      DIRECTORY,
      permissions(() => false),
    );

    expect(resumed.id).toBe(first.id);
    expect(logs.filter((entry) => entry.includes('fake-agy started with:')).length).toBe(2);
  });

  it('does not close agy while a turn is waiting for permission', async () => {
    const logs: string[] = [];
    const agy = startRuntime({
      idleTimeout: 80,
      log: (message) => logs.push(message),
    });

    const session = await agy.session('ses_busy', DIRECTORY, slowPermission);
    const response = await session.prompt([{ type: 'text', text: 'needs permission' }], () => {});

    expect(response.stopReason).toBe('end_turn');
    expect(logs).not.toContain('agy acp idle; closing process');
  });

  it('resumes a persisted session ID and falls back to a new session when resuming fails', async () => {
    const agy = startRuntime();
    const persisted = 'fake-session-99999-1';

    const resumed = await agy.session(
      'ses_persisted',
      DIRECTORY,
      permissions(() => false),
      persisted,
    );

    expect(resumed.id).toBe(persisted);

    const fallback = await agy.session(
      'ses_missing',
      DIRECTORY,
      permissions(() => false),
      'missing-session',
    );

    expect(fallback.id).not.toBe('missing-session');
    expect(fallback.id).toMatch(/^fake-session-/);
  });
});

describe('createLanguageModel', () => {
  it('streams a turn: reasoning, agy’s tool, text and the finish, with the model and variant selected', async () => {
    const windows: string[] = [];

    const model = createLanguageModel(
      'gemini-3.8-flash',
      modelContext(startRuntime(), { onContextWindow: (id, size) => windows.push(`${id}: ${size}`) }),
    );

    const { stream } = await model.doStream(call('hello', { [SESSION_HEADER]: 'ses_a', [VARIANT_HEADER]: 'low' }));

    const parts = await collect(stream);

    expect(parts.map((part) => part.type)).toEqual([
      'stream-start',
      'reasoning-start',
      'reasoning-delta',
      'reasoning-end',
      'tool-call',
      'tool-result',
      'text-start',
      'text-delta',
      'text-delta',
      'text-end',
      'finish',
    ]);

    expect(text(parts)).toBe('echo: hello ({"model":"gemini-3.8-flash","thought_level":"low"})');

    expect(parts).toContainEqual(expect.objectContaining({ type: 'tool-call', toolName: 'execute', providerExecuted: true }));

    expect(parts.at(-1)).toMatchObject({
      type: 'finish',
      usage: { inputTokens: { total: 1200, noCache: 1000, cacheRead: 200 }, outputTokens: { total: 34, reasoning: 30 } },
    });

    expect(windows).toEqual(['gemini-3.8-flash: 1048576']);
  });

  it('asks the location that opened the session, when locations share one runtime', async () => {
    const asked: string[] = [];
    const agy = startRuntime();

    const record = (location: string, answer: boolean) =>
      permissions((request, sessionID) => {
        asked.push(`${location} ${sessionID}: ${request.toolCall.title ?? ''}`);

        return answer;
      });

    const allowing = createLanguageModel('gemini-4-neon', modelContext(agy, { requestPermission: record('a', true) }));
    const refusing = createLanguageModel('gemini-4-neon', modelContext(agy, { requestPermission: record('b', false) }));

    const first = await allowing.doStream(call('needs permission', { [SESSION_HEADER]: 'ses_a' }));
    const firstText = text(await collect(first.stream));
    const second = await refusing.doStream(call('needs permission', { [SESSION_HEADER]: 'ses_b' }));
    const secondText = text(await collect(second.stream));

    expect(firstText).toContain('permission: yes.');
    expect(secondText).toContain('permission: no.');
    expect(asked).toEqual(['a ses_a: Run rm -rf build', 'b ses_b: Run rm -rf build']);
  });

  it('refuses a call without the OpenCode session, or without new user input', async () => {
    const model = createLanguageModel('gemini-4-neon', modelContext(startRuntime()));

    await expect(model.doStream({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }] })).rejects.toThrow(
      SESSION_HEADER,
    );

    await expect(model.doStream(call('hello', {}))).rejects.toThrow(SESSION_HEADER);

    await expect(
      model.doStream({
        prompt: [{ role: 'assistant', content: [{ type: 'text', text: 'done' }] }],
        headers: { [SESSION_HEADER]: 's' },
      }),
    ).rejects.toThrow('new user input');
  });

  it('starts the turn with the input OpenCode’s compaction folded into its checkpoint, once', async () => {
    const pending = new Map<string, CompactionRecovery>([
      ['ses_compacted', { kind: 'input', message: { role: 'user', content: [{ type: 'text', text: 'o?' }] } }],
      ['ses_typed', { kind: 'input', message: { role: 'user', content: [{ type: 'text', text: 'stale' }] } }],
      ['ses_settled', { kind: 'settled' }],
    ]);

    const taken: string[] = [];

    const model = createLanguageModel(
      'gemini-4-neon',
      modelContext(startRuntime(), {
        takeCompactionRecovery: (sessionID, wait) => {
          const input = pending.get(sessionID);

          taken.push(`${sessionID} ${wait ? 'waits' : 'takes'}`);
          pending.delete(sessionID);

          return Promise.resolve(input);
        },
      }),
    );

    const checkpoint = (sessionID: string): CallOptions =>
      call('<conversation-checkpoint>\n<summary>\nAntigravity keeps the context.\n</summary>\n</conversation-checkpoint>', {
        [SESSION_HEADER]: sessionID,
      });

    expect(text(await collect((await model.doStream(checkpoint('ses_compacted'))).stream))).toContain('echo: o?');

    await expect(model.doStream(checkpoint('ses_compacted'))).rejects.toThrow('new user input');

    // A manual compaction that interrupted a parked turn ends OpenCode's follow-up checkpoint step locally, once.
    const settled = await collect((await model.doStream(checkpoint('ses_settled'))).stream);

    expect(settled.map((part) => part.type)).toEqual(['stream-start', 'text-start', 'text-delta', 'text-end', 'finish']);
    expect(text(settled)).toContain('Compacted the conversation');
    await expect(model.doStream(checkpoint('ses_settled'))).rejects.toThrow('new user input');

    // New input of its own wins, and the input left over is dropped.
    expect(text(await collect((await model.doStream(call('typed', { [SESSION_HEADER]: 'ses_typed' }))).stream))).toContain(
      'echo: typed',
    );

    expect(pending.size).toBe(0);
    // Only a call that brings nothing but the checkpoint may wait for the compaction's input.
    expect(taken).toEqual([
      'ses_compacted waits',
      'ses_compacted waits',
      'ses_settled waits',
      'ses_settled waits',
      'ses_typed takes',
    ]);
  });

  it('resumes a parked turn with recovered tool results when compaction folds them into a checkpoint', async () => {
    const recovered = new Map<string, CompactionRecovery>();

    const model = createLanguageModel(
      'gemini-4-neon',
      modelContext(startRuntime({ bridge: true }), {
        tools: true,
        requestPermission: allowAll,
        takeCompactionRecovery: (sessionID) => {
          const entry = recovered.get(sessionID);

          recovered.delete(sessionID);

          return Promise.resolve(entry);
        },
      }),
    );

    const parked = await collect(
      (
        await model.doStream({
          ...call('use-opencode:skill', { [SESSION_HEADER]: 'ses_parked_compact' }),
          tools: [{ type: 'function', name: 'skill', description: 'Load a skill', inputSchema: {} }],
        })
      ).stream,
    );

    const toolCall = parked.find((part) => part.type === 'tool-call');
    const toolCallId = toolCall?.type === 'tool-call' ? toolCall.toolCallId : '';

    expect(toolCallId).toMatch(/^opencode-/);

    recovered.set('ses_parked_compact', {
      kind: 'tool-results',
      results: [{ toolCallId, result: { content: [{ type: 'text', text: 'recovered skill output' }] } }],
    });

    const resumed = await collect(
      (
        await model.doStream(
          call('<conversation-checkpoint>Antigravity keeps the context.</conversation-checkpoint>', {
            [SESSION_HEADER]: 'ses_parked_compact',
          }),
        )
      ).stream,
    );

    expect(text(resumed)).toContain('tool result: recovered skill output');
  });

  it('refuses a prompt that starts with a background command of agy, and lets skills through', async () => {
    const model = createLanguageModel('gemini-4-neon', modelContext(startRuntime()));

    await expect(model.doStream(call('/schedule every 5m say hi', { [SESSION_HEADER]: 'ses_a' }))).rejects.toThrow(
      '/schedule runs outside your turn',
    );

    const { stream } = await model.doStream(call('/papita do it', { [SESSION_HEADER]: 'ses_a' }));

    expect(text(await collect(stream))).toContain('echo: /papita do it');
  });

  it('sends the audio OpenCode refused, read back for the session, and the refusal as text without heldFiles', async () => {
    const refusal = 'ERROR: Cannot read "note.wav" (this model does not support audio input). Inform the user.';
    const asked: string[] = [];
    const agy = startRuntime();

    const refused = (sessionID: string): CallOptions => ({
      prompt: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'count the beeps' },
            { type: 'text', text: refusal },
          ],
        },
      ],
      headers: { [SESSION_HEADER]: sessionID },
    });

    const model = createLanguageModel(
      'gemini-4-neon',
      modelContext(agy, {
        heldFiles: (sessionID) => {
          asked.push(sessionID);

          return Promise.resolve([{ filename: 'note.wav', mediaType: 'audio/wav', data: 'AQID' }]);
        },
      }),
    );

    const held = await model.doStream(refused('ses_held'));

    expect(text(await collect(held.stream))).toContain('count the beeps [audio]');
    expect(asked).toEqual(['ses_held']);

    const plain = await createLanguageModel('gemini-4-neon', modelContext(agy)).doStream(refused('ses_plain'));

    expect(text(await collect(plain.stream))).toContain(refusal);
  });

  it('does not offer doGenerate', async () => {
    const model = createLanguageModel('gemini-4-neon', modelContext(startRuntime()));

    await expect(model.doGenerate(call('hello', { [SESSION_HEADER]: 's' }))).rejects.toThrow('doStream');
  });

  it('uses savedSessionId to resume and reports the session ID through onSessionId', async () => {
    const saved = new Map<string, string>([['ses_resume', 'fake-session-12345-1']]);
    const recorded: string[] = [];

    const model = createLanguageModel(
      'gemini-4-neon',
      modelContext(startRuntime(), {
        savedSessionId: (sessionID) => saved.get(sessionID),
        onSessionId: (sessionID, agySessionId) => recorded.push(`${sessionID}=${agySessionId}`),
      }),
    );

    const { stream } = await model.doStream(call('continue', { [SESSION_HEADER]: 'ses_resume' }));

    await collect(stream);

    expect(recorded).toEqual(['ses_resume=fake-session-12345-1']);
  });

  it('emits an error part when session.prompt rejects, and cancels cleanly on abort or stream cancel', async () => {
    let promptSignal: AbortSignal | undefined;

    const failingRuntime: AgyRuntime = {
      embedsMedia: () => Promise.resolve(false),
      catalog: () => Promise.resolve({ models: [] }),
      watchCatalog: () => () => {},
      watchTitles: () => () => {},
      existing: () => undefined,
      forget: () => Promise.resolve(),
      dispose: () => Promise.resolve(),
      turns: createTurnRunner(),
      offered: () => new Set(),
      session: () =>
        Promise.resolve({
          id: 'agy-err',
          configure: () => Promise.resolve(),
          prompt: () => Promise.reject(new Error('boom')),
          title: () => Promise.resolve(undefined),
        }),
    };

    const failingModel = createLanguageModel('gemini-4-neon', modelContext(failingRuntime));
    const failed = await failingModel.doStream(call('hi', { [SESSION_HEADER]: 'ses_err' }));

    await expect(collect(failed.stream)).resolves.toContainEqual({ type: 'error', error: new Error('boom') });

    const cancellingRuntime: AgyRuntime = {
      embedsMedia: () => Promise.resolve(false),
      catalog: () => Promise.resolve({ models: [] }),
      watchCatalog: () => () => {},
      watchTitles: () => () => {},
      existing: () => undefined,
      forget: () => Promise.resolve(),
      dispose: () => Promise.resolve(),
      turns: createTurnRunner(),
      offered: () => new Set(),
      session: () =>
        Promise.resolve({
          id: 'agy-cancel',
          configure: () => Promise.resolve(),
          prompt: (_blocks, onUpdate, signal) => {
            promptSignal = signal;

            return new Promise((resolve) => {
              signal?.addEventListener('abort', () => {
                // Emitting after stream cancel should be ignored without throwing.
                onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'late' } });
                resolve({ stopReason: 'cancelled' });
              });
            });
          },
          title: () => Promise.resolve(undefined),
        }),
    };

    const controller = new AbortController();
    const abortModel = createLanguageModel('gemini-4-neon', modelContext(cancellingRuntime));

    const aborted = await abortModel.doStream({
      ...call('hi', { [SESSION_HEADER]: 'ses_abort' }),
      abortSignal: controller.signal,
    });

    controller.abort();

    const abortedParts = await collect(aborted.stream);

    expect(promptSignal?.aborted).toBe(true);

    expect(abortedParts.at(-1)).toEqual({
      type: 'error',
      error: new Error('OpenCode aborted the model call, so the turn was cancelled.'),
    });

    const cancelled = await abortModel.doStream(call('hi', { [SESSION_HEADER]: 'ses_cancel' }));
    const reader = cancelled.stream.getReader();

    await reader.cancel();

    expect(promptSignal?.aborted).toBe(true);
  });
});

async function streamWarning(
  prompt: AgySession['prompt'],
  input: string | Extract<PromptMessage, { role: 'user' }>['content'] = 'read the file',
  abortSignal?: AbortSignal,
) {
  const session: AgySession = {
    id: 'agy-warning',
    configure: () => Promise.resolve(),
    prompt,
    title: () => Promise.resolve(undefined),
  };

  const agy = { ...startRuntime(), session: () => Promise.resolve(session) };

  const onTurnEnd = vi.fn<NonNullable<LanguageModelContext['onTurnEnd']>>();
  const model = createLanguageModel('gemini-helium', modelContext(agy, { autoRetry: true, onTurnEnd }));

  const { stream } = await model.doStream({
    prompt: [{ role: 'user', content: typeof input === 'string' ? [{ type: 'text', text: input }] : input }],
    headers: { [SESSION_HEADER]: 'ses_warning' },
    ...(abortSignal ? { abortSignal } : {}),
  });

  const parts = await collect(stream);

  expect(onTurnEnd).toHaveBeenCalledExactlyOnceWith('ses_warning', session);

  return parts;
}

describe('terminal ACP warnings', () => {
  const warning = '⚠ NOT_FOUND (code 404): Requested entity was not found.';
  const warningChunk = `\n${warning}\n`;

  it('stops after one continuation, preserving the last usage and message ID on failure', async () => {
    const prompt = vi.fn<AgySession['prompt']>((blocks, update) => {
      const continued = blocks.some((block) => block.type === 'text' && block.text === 'continue');

      update({
        sessionUpdate: 'agent_message_chunk',
        messageId: continued ? 'step-3' : 'step-1',
        content: { type: 'text', text: warningChunk },
      });
      update({ sessionUpdate: 'usage_update', used: continued ? 99 : 55, size: 1000 });

      return Promise.resolve({ stopReason: 'end_turn' });
    });

    const parts = await streamWarning(prompt);

    expect(prompt).toHaveBeenCalledTimes(2);
    expect(prompt.mock.calls[1]?.[0]).toEqual([{ type: 'text', text: 'continue' }]);

    expect(parts.at(-2)).toMatchObject({
      type: 'finish',
      finishReason: { unified: 'error', raw: 'end_turn' },
      providerMetadata: { antigravity: { sessionId: 'agy-warning', messageId: 'step-3' } },
      usage: { inputTokens: { total: 99 } },
    });

    expect(parts.at(-1)).toEqual({ type: 'error', error: new Error(warning) });
  });

  it('keeps the first context size and fork point out of a continuation with its own counts but no ID', async () => {
    const prompt = vi
      .fn<AgySession['prompt']>()
      .mockImplementationOnce((_blocks, update) => {
        update({ sessionUpdate: 'agent_message_chunk', messageId: 'step-1', content: { type: 'text', text: warningChunk } });
        update({ sessionUpdate: 'usage_update', used: 55, size: 1000 });

        return Promise.resolve({ stopReason: 'end_turn' });
      })
      .mockImplementationOnce((_blocks, update) => {
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Recovered' } });

        return Promise.resolve({ stopReason: 'end_turn' as const, usage: { inputTokens: 90, outputTokens: 9 } });
      });

    const finish = (await streamWarning(prompt)).at(-1);

    expect(finish).toMatchObject({ type: 'finish', usage: { inputTokens: { total: 90 }, outputTokens: { total: 9 } } });
    expect(finish).not.toHaveProperty('providerMetadata');
  });

  it('uses the latest occupancy when a continuation rejects after reporting usage', async () => {
    const prompt = vi
      .fn<AgySession['prompt']>()
      .mockImplementationOnce((_blocks, update) => {
        update({ sessionUpdate: 'agent_message_chunk', messageId: 'step-1', content: { type: 'text', text: warningChunk } });

        return Promise.resolve({ stopReason: 'end_turn' as const, usage: { inputTokens: 50, outputTokens: 5 } });
      })
      .mockImplementationOnce((_blocks, update) => {
        update({ sessionUpdate: 'usage_update', used: 99, size: 1000 });

        return Promise.reject(new Error('disconnected'));
      });

    const parts = await streamWarning(prompt);

    expect(parts.at(-2)).toMatchObject({ type: 'finish', usage: { inputTokens: { total: 99 } } });
    expect(parts.at(-1)).toEqual({ type: 'error', error: new Error('disconnected') });
  });

  it.each([new Error('disconnected'), 'disconnected'])('keeps the first fork point if continue rejects: %s', async (error) => {
    const prompt = vi
      .fn<AgySession['prompt']>()
      .mockImplementationOnce((_blocks, update) => {
        update({ sessionUpdate: 'agent_message_chunk', messageId: 'step-1', content: { type: 'text', text: warningChunk } });

        return Promise.resolve({ stopReason: 'end_turn' });
      })
      .mockRejectedValueOnce(error);

    const parts = await streamWarning(prompt);

    expect(parts.at(-2)).toMatchObject({ providerMetadata: { antigravity: { messageId: 'step-1' } } });
    expect(parts.at(-1)).toEqual({ type: 'error', error: new Error('disconnected') });
  });

  it.each([
    '⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 45m30s.',
    '⚠ RESOURCE_EXHAUSTED (code 429): Quota exhausted.',
    '⚠ UNAUTHENTICATED (code 401): Sign in.',
    '⚠ PERMISSION_DENIED (code 403): Permission denied.',
    '⚠ NOT_FOUND (code 404): Another resource.',
    '⚠ INTERNAL (code 500): Server error.',
  ])('reports %s without continuing', async (diagnostic) => {
    const prompt = vi.fn<AgySession['prompt']>((_blocks, update) => {
      update({
        sessionUpdate: 'agent_message_chunk',
        messageId: 'step-1',
        content: { type: 'text', text: `\n${diagnostic}\n` },
      });

      return Promise.resolve({ stopReason: 'end_turn' });
    });

    expect((await streamWarning(prompt)).at(-1)).toEqual({ type: 'error', error: new Error(diagnostic) });
    expect(prompt).toHaveBeenCalledOnce();
  });

  it.each([
    [`quote the following: ${warning}`, warningChunk],
    ['explain', warning],
    ['explain', `\n⚠\uFE0F NOT_FOUND (code 404): Requested entity was not found.\n`],
    ['explain', `The message was ${warning}`],
    ['explain', `\n${warning}\nRecovered.`],
    ['explain', `\n⚠ INTERNAL (code 500): ${'x'.repeat(1025)}\n`],
    ['explain', `\n⚠ INTERNAL (code 500): ${'x'.repeat(1002)}\n`],
  ])('leaves quotes, prose and nonterminal diagnostics alone (%#)', async (input, answer) => {
    const prompt = vi.fn<AgySession['prompt']>((_blocks, update) => {
      update({ sessionUpdate: 'agent_message_chunk', messageId: 'step-1', content: { type: 'text', text: answer } });

      return Promise.resolve({ stopReason: 'end_turn' });
    });

    const parts = await streamWarning(prompt, input);

    expect(text(parts)).toBe(answer);
    expect(parts.at(-1)).toMatchObject({ type: 'finish', finishReason: { unified: 'stop' } });
    expect(prompt).toHaveBeenCalledOnce();
  });

  it('ignores multi-chunk messages on the same ID and warnings followed by tool activity', async () => {
    const prompt = vi.fn<AgySession['prompt']>((_blocks, update) => {
      update({ sessionUpdate: 'agent_message_chunk', messageId: 'step-1', content: { type: 'text', text: warningChunk } });
      update({ sessionUpdate: 'tool_call', toolCallId: 't', title: 'read', status: 'completed' });
      update({ sessionUpdate: 'agent_message_chunk', messageId: 'step-2', content: { type: 'text', text: 'Normal text.' } });
      update({ sessionUpdate: 'agent_message_chunk', messageId: 'step-2', content: { type: 'text', text: warningChunk } });

      return Promise.resolve({ stopReason: 'end_turn' });
    });

    expect((await streamWarning(prompt)).at(-1)).toMatchObject({ type: 'finish', finishReason: { unified: 'stop' } });
    expect(prompt).toHaveBeenCalledOnce();
  });

  it('continues a mid-turn 404 emitted on a fresh message ID after prior text', async () => {
    const prompt = vi
      .fn<AgySession['prompt']>()
      .mockImplementationOnce((_blocks, update) => {
        update({ sessionUpdate: 'agent_message_chunk', messageId: 'step-5403', content: { type: 'text', text: 'Partial.' } });
        update({ sessionUpdate: 'agent_message_chunk', messageId: 'step-5405', content: { type: 'text', text: warningChunk } });
        update({ sessionUpdate: 'usage_update', used: 55, size: 1000 });

        return Promise.resolve({ stopReason: 'end_turn' });
      })
      .mockImplementationOnce((_blocks, update) => {
        update({ sessionUpdate: 'agent_message_chunk', messageId: 'step-5407', content: { type: 'text', text: 'Done.' } });

        return Promise.resolve({ stopReason: 'end_turn' });
      });

    const parts = await streamWarning(prompt);

    expect(text(parts)).toContain('Partial.');
    expect(text(parts)).toContain('Done.');

    expect(parts.at(-1)).toMatchObject({
      type: 'finish',
      finishReason: { unified: 'stop' },
      providerMetadata: { antigravity: { messageId: 'step-5407' } },
      usage: { inputTokens: { total: 55 } },
    });

    expect(prompt).toHaveBeenCalledTimes(2);
  });

  it('continues an unnumbered diagnostic after a numbered message and falls back to the first usage', async () => {
    const prompt = vi
      .fn<AgySession['prompt']>()
      .mockImplementationOnce((_blocks, update) => {
        update({ sessionUpdate: 'agent_message_chunk', messageId: 'step-1', content: { type: 'text', text: 'Partial.' } });
        update({ sessionUpdate: 'agent_message_chunk', messageId: null, content: { type: 'text', text: warningChunk } });
        update({ sessionUpdate: 'usage_update', used: 55, size: 1000 });

        return Promise.resolve({ stopReason: 'end_turn' });
      })
      .mockImplementationOnce((_blocks, update) => {
        update({ sessionUpdate: 'agent_thought_chunk', messageId: 'step-3', content: { type: 'text', text: 'Thinking' } });

        return Promise.resolve({ stopReason: 'end_turn' });
      });

    expect((await streamWarning(prompt)).at(-1)).toMatchObject({
      providerMetadata: { antigravity: { messageId: 'step-3' } },
      usage: { inputTokens: { total: 55 } },
    });

    expect(prompt).toHaveBeenCalledTimes(2);
  });

  it('recognizes quotes from split user input and text attachments', async () => {
    const prompt = vi.fn<AgySession['prompt']>((_blocks, update) => {
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: warningChunk } });

      return Promise.resolve({ stopReason: 'end_turn' });
    });

    const split = await streamWarning(prompt, [
      { type: 'text', text: warning.slice(0, 12) },
      { type: 'text', text: warning.slice(12) },
    ]);

    const attached = await streamWarning(prompt, [
      { type: 'file', mediaType: 'image/png', data: 'AQID' },
      { type: 'file', mediaType: 'text/plain', data: Buffer.from(warning) },
    ]);

    expect(split.at(-1)).toMatchObject({ finishReason: { unified: 'stop' } });
    expect(attached.at(-1)).toMatchObject({ finishReason: { unified: 'stop' } });
    expect(prompt).toHaveBeenCalledTimes(2);
  });

  it('does not continue after a failed tool', async () => {
    const prompt = vi.fn<AgySession['prompt']>((_blocks, update) => {
      update({ sessionUpdate: 'tool_call', toolCallId: 't', title: 'read', status: 'failed' });
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: warningChunk } });

      return Promise.resolve({ stopReason: 'end_turn' });
    });

    expect((await streamWarning(prompt)).at(-1)).toEqual({ type: 'error', error: new Error(warning) });
    expect(prompt).toHaveBeenCalledOnce();
  });

  it('gives cancellation precedence over a racing terminal warning', async () => {
    const controller = new AbortController();
    const prompt = vi.fn<AgySession['prompt']>((_blocks, update) => {
      update({ sessionUpdate: 'agent_message_chunk', messageId: 'step-1', content: { type: 'text', text: warningChunk } });
      controller.abort();

      return Promise.resolve({ stopReason: 'end_turn' });
    });

    const parts = await streamWarning(prompt, 'read', controller.signal);

    expect(prompt).toHaveBeenCalledOnce();
    expect(parts.at(-2)).toMatchObject({ finishReason: { raw: 'cancelled', unified: 'other' } });

    expect(parts.at(-1)).toMatchObject({
      type: 'error',
      error: expect.objectContaining({ message: expect.stringContaining('aborted') }),
    });
  });

  it('cancels an in-flight continuation through the same signal', async () => {
    const controller = new AbortController();

    const prompt = vi
      .fn<AgySession['prompt']>()
      .mockImplementationOnce((_blocks, update) => {
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: warningChunk } });

        return Promise.resolve({ stopReason: 'end_turn' });
      })
      .mockImplementationOnce(() => {
        controller.abort();

        return Promise.resolve({ stopReason: 'cancelled' });
      });

    const parts = await streamWarning(prompt, 'read', controller.signal);

    expect(prompt.mock.calls[1]?.[2]).toBe(prompt.mock.calls[0]?.[2]);
    expect(prompt.mock.calls[1]?.[2]?.aborted).toBe(true);
    expect(parts.at(-1)).toMatchObject({ type: 'error' });
  });
});

function resumeWith(first: CallOptions, toolCallId: string, value: string, sessionID: string): CallOptions {
  return {
    ...first,
    headers: { [SESSION_HEADER]: sessionID },
    prompt: [
      ...first.prompt,
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId, toolName: 'skill', input: { name: 'tdd' } }] },
      {
        role: 'tool',
        content: [{ type: 'tool-result', toolCallId, toolName: 'skill', output: { type: 'text', value } }],
      },
    ],
  };
}

function bridgedCall(parts: readonly StreamPart[]): Extract<StreamPart, { type: 'tool-call' }> | undefined {
  return parts.find(
    (part): part is Extract<StreamPart, { type: 'tool-call' }> => part.type === 'tool-call' && !part.providerExecuted,
  );
}

const allowAll: RequestPermission = (request) => Promise.resolve(answerPermission(request.options, true));

describe('the tools bridge', () => {
  const tools: NonNullable<CallOptions['tools']> = [
    { type: 'function', name: 'read', description: 'Read a file', inputSchema: { type: 'object' } },
    { type: 'function', name: 'skill', description: 'Load a skill', inputSchema: { type: 'object' } },
  ];

  function withTools(text: string, sessionID: string, offered: CallOptions['tools'] = tools): CallOptions {
    return { ...call(text, { [SESSION_HEADER]: sessionID }), tools: offered };
  }

  it('lets agy call an OpenCode tool: the model call parks on it and the next one continues the turn', async () => {
    const model = createLanguageModel(
      'gemini-4-neon',
      modelContext(startRuntime({ bridge: true }), { tools: true, requestPermission: allowAll }),
    );

    const first = withTools('use-opencode:skill {"name":"tdd"}', 'ses_bridge');
    const parked = await collect((await model.doStream(first)).stream);
    const toolCall = bridgedCall(parked);

    expect(toolCall).toMatchObject({ type: 'tool-call', toolName: 'skill', input: '{"name":"tdd"}' });
    expect(toolCall).not.toHaveProperty('providerExecuted');
    expect(parked.filter((part) => part.type === 'tool-call')).toHaveLength(1);
    expect(parked.at(-1)).toMatchObject({ type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' } });

    const resumed = await collect(
      (await model.doStream(resumeWith(first, String(toolCall?.toolCallId), 'skill loaded', 'ses_bridge'))).stream,
    );

    expect(text(resumed)).toBe('tool result: skill loaded');
    expect(resumed.some((part) => part.type === 'tool-call')).toBe(false);
    expect(resumed.at(-1)).toMatchObject({ type: 'finish', finishReason: { unified: 'stop' } });
  });

  it('parks and resumes a bridged call when agy disambiguates the bridge server name', async () => {
    const model = createLanguageModel(
      'gemini-4-neon',
      modelContext(startRuntime({ bridge: true }), { tools: true, requestPermission: allowAll }),
    );

    const first = withTools('use-opencode:skill {"name":"tdd"} disambiguated', 'ses_disambiguated');
    const parked = await collect((await model.doStream(first)).stream);
    const toolCall = bridgedCall(parked);

    expect(toolCall).toMatchObject({ type: 'tool-call', toolName: 'skill', input: '{"name":"tdd"}' });
    expect(toolCall).not.toHaveProperty('providerExecuted');
    expect(parked.filter((part) => part.type === 'tool-call')).toHaveLength(1);
    expect(parked.at(-1)).toMatchObject({ type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' } });

    const resumed = await collect(
      (await model.doStream(resumeWith(first, String(toolCall?.toolCallId), 'skill loaded', 'ses_disambiguated'))).stream,
    );

    expect(text(resumed)).toBe('tool result: skill loaded');
    expect(resumed.at(-1)).toMatchObject({ type: 'finish', finishReason: { unified: 'stop' } });
  });

  it('parks twice in one turn when agy makes two calls one after the other', async () => {
    const model = createLanguageModel(
      'gemini-4-neon',
      modelContext(startRuntime({ bridge: true }), { tools: true, requestPermission: allowAll }),
    );

    const first = withTools('use-opencode:skill twice', 'ses_twice');
    const one = bridgedCall(await collect((await model.doStream(first)).stream));
    const secondCall = resumeWith(first, String(one?.toolCallId), 'one', 'ses_twice');
    const parkedAgain = await collect((await model.doStream(secondCall)).stream);
    const two = bridgedCall(parkedAgain);

    expect(two?.toolCallId).not.toBe(one?.toolCallId);
    expect(parkedAgain.at(-1)).toMatchObject({ finishReason: { unified: 'tool-calls' } });

    const done = await collect(
      (await model.doStream(resumeWith(secondCall, String(two?.toolCallId), 'two', 'ses_twice'))).stream,
    );

    expect(text(done)).toBe('tool result: one | two');
    expect(done.at(-1)).toMatchObject({ finishReason: { unified: 'stop' } });
  });

  it('offers nothing to a server started like one from mcp_config.json (manual mode is not supported)', async () => {
    const model = createLanguageModel(
      'gemini-4-neon',
      modelContext(startRuntime({ bridge: true }), { tools: true, requestPermission: allowAll }),
    );

    expect(text(await collect((await model.doStream(withTools('use-opencode:skill manual-mcp', 'ses_manual'))).stream))).toBe(
      'tool not offered: skill',
    );
  });

  it('cancels the turn when agy cuts a parked call, and the late result gets the rest and why', async () => {
    const model = createLanguageModel(
      'gemini-4-neon',
      modelContext(startRuntime({ bridge: true }), { tools: true, requestPermission: allowAll }),
    );

    const first = withTools('use-opencode:skill mcp-timeout:600', 'ses_timeout');
    const toolCall = bridgedCall(await collect((await model.doStream(first)).stream));

    await new Promise((resolve) => setTimeout(resolve, 700));

    const rest = await collect(
      (await model.doStream(resumeWith(first, String(toolCall?.toolCallId), 'too late', 'ses_timeout'))).stream,
    );

    expect(rest.map((part) => part.type)).toEqual(['stream-start', 'finish', 'error']);

    expect(rest[1]).toMatchObject({
      finishReason: { raw: 'cancelled' },
      providerMetadata: { antigravity: { messageId: 'step-1' } },
    });

    expect(rest.at(-1)).toMatchObject({
      error: expect.objectContaining({
        message: expect.stringMatching(
          /^agy stopped waiting for the OpenCode tool "skill" after \d+ s .* OpenCode had not returned its result\.$/,
        ),
      }),
    });
  });

  it("refuses a call for a tool the session's latest request no longer offers", async () => {
    const model = createLanguageModel(
      'gemini-4-neon',
      modelContext(startRuntime({ bridge: true }), { tools: true, requestPermission: allowAll }),
    );

    // Waits for the server's tool list, read while `skill` is offered.
    await collect((await model.doStream(withTools('use-opencode:nothing', 'ses_changed'))).stream);

    // agy listed `skill` when the server started; this request offers nothing to bridge.
    const parts = await collect(
      (await model.doStream(withTools('use-opencode:skill', 'ses_changed', tools.slice(0, 1)))).stream,
    );

    expect(text(parts)).toBe('tool error: OpenCode does not offer this tool in this session.');
  });

  it('runs agy without the bridge when it cannot start', async () => {
    const logged: string[] = [];

    vi.stubEnv('TMPDIR', '/nonexistent/antigravity-test');

    const agy = startRuntime({ bridge: true, log: (message) => logged.push(message) });
    const model = createLanguageModel('gemini-4-neon', modelContext(agy, { tools: true, requestPermission: allowAll }));
    const parts = await collect((await model.doStream(withTools('use-opencode:skill', 'ses_nobridge'))).stream);

    vi.unstubAllEnvs();

    expect(text(parts)).toBe('tool not offered: skill');
    expect(logged).toContain('the tools bridge could not start; agy runs without OpenCode tools');
  });

  it('offers no MCP server when the tools option is off or the request has nothing to bridge', async () => {
    const agy = startRuntime({ bridge: true });
    const off = createLanguageModel('gemini-4-neon', modelContext(agy, { tools: false, requestPermission: allowAll }));
    const on = createLanguageModel('gemini-4-neon', modelContext(agy, { tools: true, requestPermission: allowAll }));

    expect(text(await collect((await off.doStream(withTools('use-opencode:skill', 'ses_off'))).stream))).toContain(
      'tool not offered',
    );
    expect(
      text(await collect((await on.doStream(withTools('use-opencode:skill', 'ses_none', tools.slice(0, 1)))).stream)),
    ).toContain('tool not offered');

    await expect(off.doStream(resumeWith(withTools('x', 'ses_off'), 'c1', 'v', 'ses_off'))).rejects.toThrow('new user input');

    // With tools on, results no live turn issued get an empty finish rather than an error.
    expect(
      (await collect((await on.doStream(resumeWith(withTools('x', 'ses_on'), 'c1', 'v', 'ses_on'))).stream)).map(
        (part) => part.type,
      ),
    ).toEqual(['stream-start', 'finish']);
  });

  it('rejects the model call when the session cannot be configured, with the tools bridge on or off', async () => {
    const failing: AgyRuntime = {
      embedsMedia: () => Promise.resolve(false),
      catalog: () => Promise.resolve({ models: [] }),
      watchCatalog: () => () => {},
      watchTitles: () => () => {},
      existing: () => undefined,
      forget: () => Promise.resolve(),
      dispose: () => Promise.resolve(),
      turns: createTurnRunner(),
      offered: () => new Set(),
      session: () =>
        Promise.resolve({
          id: 'agy-config',
          configure: () => Promise.reject(new Error('unknown model')),
          prompt: () => Promise.reject(new Error('never prompted')),
          title: () => Promise.resolve(undefined),
        }),
    };

    for (const tools of [false, true]) {
      const model = createLanguageModel('gemini-4-neon', modelContext(failing, { tools }));

      await expect(model.doStream(withTools('hi', 'ses_config'))).rejects.toThrow('unknown model');
    }
  });
});

function answerQuestion(first: CallOptions, toolCallId: string, output: ToolResultOutput, sessionID: string): CallOptions {
  return {
    ...first,
    headers: { [SESSION_HEADER]: sessionID },
    prompt: [
      ...first.prompt,
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId, toolName: 'question', input: {} }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId, toolName: 'question', output }] },
    ],
  };
}

function askingModel(): ReturnType<typeof createLanguageModel> {
  return createLanguageModel(
    'gemini-4-neon',
    modelContext(startRuntime({ bridge: true }), { tools: true, requestPermission: allowAll }),
  );
}

describe("agy's questions", () => {
  const tools: NonNullable<CallOptions['tools']> = [
    { type: 'function', name: 'skill', description: 'Load a skill', inputSchema: { type: 'object' } },
    { type: 'function', name: 'question', description: 'Ask the user', inputSchema: { type: 'object' } },
  ];

  function ask(text: string, sessionID: string, offered: CallOptions['tools'] = tools): CallOptions {
    return { ...call(text, { [SESSION_HEADER]: sessionID }), tools: offered };
  }

  it("asks agy's ask_question with OpenCode's question tool and sends the answers back as the form's values", async () => {
    const asking = askingModel();
    const first = ask('ask-question', 'ses_ask');
    const parked = await collect((await asking.doStream(first)).stream);
    const question = bridgedCall(parked);

    expect(parked).toContainEqual(
      expect.objectContaining({ type: 'tool-call', toolName: 'ask_question', providerExecuted: true }),
    );

    expect(parked).toContainEqual(expect.objectContaining({ type: 'tool-result', toolName: 'ask_question', isError: false }));
    expect(question).toMatchObject({ toolName: 'question' });

    expect(JSON.parse(String(question?.input))).toEqual({
      questions: [
        {
          question: 'Pick a letter',
          header: 'Question 1',
          options: [
            { label: 'A', description: '' },
            { label: 'B', description: '' },
          ],
        },
        {
          question: 'Pick colors',
          header: 'Question 2',
          options: [
            { label: 'Red', description: '' },
            { label: 'Green', description: '' },
            { label: 'Blue', description: '' },
          ],
          multiple: true,
        },
      ],
    });

    expect(parked.at(-1)).toMatchObject({ type: 'finish', finishReason: { unified: 'tool-calls' } });

    const answered = answerQuestion(
      first,
      String(question?.toolCallId),
      {
        type: 'text',
        value:
          'User has answered your questions: "Pick a letter"="B", "Pick colors"="Red, Blue, teal". You can now continue with the user\'s answers in mind.',
      },
      'ses_ask',
    );

    const resumed = await collect((await asking.doStream(answered)).stream);

    expect(text(resumed)).toBe('answer: {"action":"accept","content":{"q1":"2","q2":["1","3"],"q2_other":"teal"}}');
    expect(resumed.some((part) => part.type === 'tool-call' || part.type === 'tool-result')).toBe(false);
    expect(resumed.at(-1)).toMatchObject({ type: 'finish', finishReason: { unified: 'stop' } });
  });

  it('resumes a parked question when OpenCode appends a <system-update> notice after the tool result', async () => {
    const asking = askingModel();
    const first = ask('ask-question', 'ses_ask_update');
    const parked = await collect((await asking.doStream(first)).stream);
    const question = bridgedCall(parked);

    const answered = answerQuestion(
      first,
      String(question?.toolCallId),
      {
        type: 'text',
        value:
          'User has answered your questions: "Pick a letter"="B", "Pick colors"="Green". You can now continue with the user\'s answers in mind.',
      },
      'ses_ask_update',
    );

    const withSystemUpdate: CallOptions = {
      ...answered,
      prompt: [
        ...answered.prompt,
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: '<system-update>\nThe instructions changed:\nInstructions from: /repo/AGENTS.md\n# Updated\n\n</system-update>',
            },
          ],
        },
      ],
    };

    const resumed = await collect((await asking.doStream(withSystemUpdate)).stream);

    expect(text(resumed)).toBe('answer: {"action":"accept","content":{"q1":"2","q2":["2"]}}');
    expect(resumed.at(-1)).toMatchObject({ type: 'finish', finishReason: { unified: 'stop' } });
  });

  it.each([
    ['Unanswered', '{"action":"decline"}'],
    ['11', '{"action":"cancel"}'],
    ['10', '{"action":"accept","content":{"count":10}}'],
  ])('returns the checked response to agy after resuming a bounded question with %s', async (answer, expected) => {
    const asking = askingModel();
    const schema = {
      type: 'object',
      required: ['count'],
      properties: { count: { type: 'integer', title: 'Count', maximum: 10 } },
    };

    const first = ask(`ask-question:${JSON.stringify(schema)}`, 'ses_count');
    const question = bridgedCall(await collect((await asking.doStream(first)).stream));

    const answered = answerQuestion(
      first,
      String(question?.toolCallId),
      {
        type: 'text',
        value: `User has answered your questions: "Count (Required; Maximum: 10)"="${answer}". You can now continue with the user's answers in mind.`,
      },
      'ses_count',
    );

    expect(text(await collect((await asking.doStream(answered)).stream))).toBe(`answer: ${expected}`);
  });

  it('cancels the form when the user dismisses the question', async () => {
    const asking = askingModel();
    const first = ask('ask-question', 'ses_dismiss');
    const question = bridgedCall(await collect((await asking.doStream(first)).stream));

    const dismissed = answerQuestion(
      first,
      String(question?.toolCallId),
      { type: 'error-text', value: 'The user dismissed this question' },
      'ses_dismiss',
    );

    expect(text(await collect((await asking.doStream(dismissed)).stream))).toBe('answer: {"action":"cancel"}');
  });

  it("lets agy ask in the chat when OpenCode's question is not offered or cannot ask the form", async () => {
    const asking = askingModel();
    const unsupported = 'ask-question:{"type":"object","properties":{"files":{"type":"array","items":{"type":"string"}}}}';

    expect(text(await collect((await asking.doStream(ask('ask-question', 'ses_noq', tools.slice(0, 1)))).stream))).toBe(
      'asked in chat',
    );

    expect(text(await collect((await asking.doStream(ask(unsupported, 'ses_unsupported'))).stream))).toBe('asked in chat');

    expect(text(await collect((await asking.doStream(ask('ask-question request-scoped', 'ses_request'))).stream))).toBe(
      'asked in chat',
    );
  });

  it('asks a form tied to no tool call', async () => {
    const asking = askingModel();
    const first = ask('ask-question no-tool-call', 'ses_notool');
    const parked = await collect((await asking.doStream(first)).stream);
    const question = bridgedCall(parked);

    expect(parked.filter((part) => part.type === 'tool-call')).toHaveLength(1);
    expect(question).toMatchObject({ toolName: 'question' });

    const answered = answerQuestion(
      first,
      String(question?.toolCallId),
      {
        type: 'text',
        value:
          'User has answered your questions: "Pick a letter"="A", "Pick colors"="Green". You can now continue with the user\'s answers in mind.',
      },
      'ses_notool',
    );

    expect(text(await collect((await asking.doStream(answered)).stream))).toBe(
      'answer: {"action":"accept","content":{"q1":"1","q2":["2"]}}',
    );
  });
});

describe("what agy is told about OpenCode's tools", () => {
  const offered: NonNullable<CallOptions['tools']> = [
    { type: 'function', name: 'skill', description: 'Load a skill. Then follow it.', inputSchema: { type: 'object' } },
    { type: 'function', name: 'execute', description: 'Run code that calls tools.', inputSchema: { type: 'object' } },
  ];

  const registry: RegistryTool[] = [
    { id: 'example_ns_lookup', namespace: 'example_ns', reach: 'codemode', description: 'Look a thing up. More.' },
    { id: 'example_ns_store', namespace: 'example_ns', reach: 'codemode', description: 'Store a thing.' },
  ];

  async function ask(
    agy: AgyRuntime,
    prompt: string,
    sessionID: string,
    overrides: Partial<LanguageModelContext> = {},
  ): Promise<string> {
    const model = createLanguageModel('gemini-4-neon', modelContext(agy, { tools: true, ...overrides }));

    return text(
      await collect((await model.doStream({ ...call(prompt, { [SESSION_HEADER]: sessionID }), tools: offered })).stream),
    );
  }

  function appended(agy: AgyRuntime, sessionID: string, overrides: Partial<LanguageModelContext> = {}): Promise<string> {
    return ask(agy, 'show-append', sessionID, overrides);
  }

  function listed(agy: AgyRuntime, sessionID: string, overrides: Partial<LanguageModelContext> = {}): Promise<string> {
    return ask(agy, 'show-tools', sessionID, overrides);
  }

  it('appends the fixed rules once, on a new session with the bridge', async () => {
    expect(await appended(startRuntime({ bridge: true, toolsPrompt: true }), 'ses_append')).toBe(`append: ${TOOLS_RULES}`);
  });

  it('lists execute with the Code Mode catalog, reading the registry each time agy starts the bridge for a session', async () => {
    const toolRegistry = vi.fn<ToolRegistry>(async () => registry);
    const agy = startRuntime({ bridge: true, toolsPrompt: true });

    const first = await listed(agy, 'ses_registry_1', { toolRegistry });

    expect(first).toBe(
      `tools: mcp_opencode_execute: Run code that calls tools.\n\n${TOOLS_PROMPT.codemode}\n- example_ns: lookup, store || mcp_opencode_skill: Load a skill. Then follow it.`,
    );
    expect(toolRegistry).toHaveBeenCalledTimes(1);

    await listed(agy, 'ses_registry_1', { toolRegistry });

    expect(toolRegistry).toHaveBeenCalledTimes(1);

    await listed(agy, 'ses_registry_2', { toolRegistry });

    expect(toolRegistry).toHaveBeenCalledTimes(2);
  });

  it('lists the tools registered since when a new agy process resumes the session', async () => {
    const recorded = new Map<string, string>();

    await listed(startRuntime({ bridge: true, toolsPrompt: true }), 'ses_fresh', {
      toolRegistry: async () => registry.slice(0, 1),
      onSessionId: (sessionID, agySessionId) => recorded.set(sessionID, agySessionId),
    });

    await runtime?.dispose();

    const resumed = await listed(startRuntime({ bridge: true, toolsPrompt: true }), 'ses_fresh', {
      toolRegistry: async () => registry,
      savedSessionId: (sessionID) => recorded.get(sessionID),
    });

    expect(resumed).toContain('\n- example_ns: lookup, store');
  });

  it('lists execute without the groups when the registry fails or does not answer within 2 s', async () => {
    const logged: string[] = [];
    const agy = startRuntime({ bridge: true, toolsPrompt: true, log: (message) => logged.push(message) });

    expect(await listed(agy, 'ses_registry_none')).toContain('mcp_opencode_execute: Run code that calls tools.');
    expect(await listed(agy, 'ses_registry_none')).not.toContain(TOOLS_PROMPT.codemode);

    const failed = await listed(agy, 'ses_registry_failed', {
      toolRegistry: async () => {
        throw new Error('registry down');
      },
    });

    expect(failed).toContain('mcp_opencode_execute: Run code that calls tools.');
    expect(failed).not.toContain(TOOLS_PROMPT.codemode);
    expect(logged).toContain('could not read OpenCode tool registry; the Code Mode catalog leaves out its groups');

    const started = Date.now();

    const slow = await listed(agy, 'ses_registry_slow', {
      toolRegistry: () => new Promise<RegistryTool[]>(() => {}),
    });

    expect(slow).not.toContain(TOOLS_PROMPT.codemode);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_900);
  }, 15_000);

  it('bounds the catalog by catalogLimit', async () => {
    const reply = await listed(startRuntime({ bridge: true, toolsPrompt: true, catalogLimit: 10 }), 'ses_limit', {
      toolRegistry: async () => registry,
    });

    expect(reply).toContain(`Run code that calls tools.\n\n${TOOLS_PROMPT.codemode}\n- …and 1 more groups`);
  });

  it('does not append again when a new agy process resumes the session', async () => {
    const recorded = new Map<string, string>();

    await appended(startRuntime({ bridge: true, toolsPrompt: true }), 'ses_resumed', {
      onSessionId: (sessionID, agySessionId) => recorded.set(sessionID, agySessionId),
    });

    await runtime?.dispose();

    const reply = await appended(startRuntime({ bridge: true, toolsPrompt: true }), 'ses_resumed', {
      savedSessionId: (sessionID) => recorded.get(sessionID),
    });

    expect(reply).toBe('append: none');
  });

  it('tells nothing with the tools option off, with toolsPrompt off, or appends nothing when agy does not take it', async () => {
    expect(await appended(startRuntime({ bridge: true, toolsPrompt: true }), 'ses_off', { tools: false })).toBe('append: none');

    // One runtime at a time: `afterEach` disposes only the last.
    await runtime?.dispose();

    const off = startRuntime({ bridge: true, toolsPrompt: false });

    expect(await appended(off, 'ses_prompt_off')).toBe('append: none');
    expect(await listed(off, 'ses_prompt_off', { toolRegistry: async () => registry })).toContain(
      'mcp_opencode_execute: Run code that calls tools.',
    );
    expect(await listed(off, 'ses_prompt_off', { toolRegistry: async () => registry })).not.toContain(TOOLS_PROMPT.codemode);

    await runtime?.dispose();

    expect(
      await appended(
        startRuntime({ bridge: true, toolsPrompt: true, extraEnv: { FAKE_AGY_NO_APPEND: '1' } }),
        'ses_unsupported',
      ),
    ).toBe('append: none');
  });

  it('appends a text of its own instead when toolsPrompt is a string, and keeps the catalog', async () => {
    const agy = startRuntime({ bridge: true, toolsPrompt: 'Ask me with question.' });

    expect(await appended(agy, 'ses_custom', { toolRegistry: async () => registry })).toBe('append: Ask me with question.');
    expect(await listed(agy, 'ses_custom', { toolRegistry: async () => registry })).toContain(TOOLS_PROMPT.codemode);
  });
});
