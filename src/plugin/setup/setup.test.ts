// cspell: words AQID

import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test';

import * as compactionModule from '../../opencode/compaction/compaction.ts';
import { toModelId, toProviderId } from '../../opencode/ids/ids.ts';
import { SESSION_HEADER, VARIANT_HEADER } from '../../opencode/language-model/language-model.types.ts';
import { TOOLS_PROMPT, TOOLS_RULES } from '../../opencode/tools/tools.types.ts';

import { createSetup } from './setup.ts';

import type { CallOptions, LanguageModel, StreamPart } from '../../opencode/ai-sdk/ai-sdk.types.ts';
import type { Plugin } from '@opencode/plugin';
import type { AISDKHooks } from '@opencode/plugin/promise/aisdk';
import type { SessionHooks } from '@opencode/plugin/promise/session';

const FAKE_AGY = fileURLToPath(new URL('../../../tests/fixtures/fake-agy.ts', import.meta.url));
const SDK_URL = import.meta.resolve('@agentclientprotocol/sdk');
const MCP_BRIDGE = fileURLToPath(new URL('../../../tests/fixtures/mcp-bridge.ts', import.meta.url));

const setup = createSetup(MCP_BRIDGE);

const DIRECTORY = realpathSync(tmpdir());
const BIN_DIR = mkdtempSync(join(DIRECTORY, 'opencode-setup-test-'));

function makeExecutable(name: string, script: string): string {
  const path = join(BIN_DIR, name);

  writeFileSync(path, script, 'utf8');
  chmodSync(path, 0o755);

  return path;
}

const FAKE_AGY_BIN = makeExecutable(
  'fake-agy',
  `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE_AGY)} "$@"\n`,
);

const QUIET_AGY_SCRIPT = join(BIN_DIR, 'quiet-agy.mjs');

writeFileSync(
  QUIET_AGY_SCRIPT,
  `import { Readable, Writable } from 'node:stream';
import { agent, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(SDK_URL)};

const stream = ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));

agent()
  .onRequest('initialize', () => ({ protocolVersion: PROTOCOL_VERSION }))
  .onRequest('session/new', () => ({ sessionId: 'quiet-1', configOptions: [] }))
  .onRequest('session/resume', () => ({ configOptions: [] }))
  .onRequest('session/close', () => ({}))
  .onRequest('session/set_config_option', () => ({ configOptions: [] }))
  .onRequest('session/prompt', async ({ params, client }) => {
    await client.notify('session/update', {
      sessionId: params.sessionId,
      update: { sessionUpdate: 'usage_update', used: 10, size: 1000 },
    });
    return { stopReason: 'end_turn' };
  })
  .connect(stream);
`,
  'utf8',
);

const QUIET_AGY_BIN = makeExecutable(
  'quiet-agy',
  `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(QUIET_AGY_SCRIPT)} "$@"\n`,
);

afterAll(() => {
  rmSync(BIN_DIR, { recursive: true, force: true });
});

type CompactionEvent =
  | {
      type: 'session.inbox.enqueued';
      data: {
        sessionID: string;
        inboxID: string;
        item: { type: 'user' | 'synthetic' | 'compaction'; payload: { text?: string } };
      };
    }
  | { type: 'session.inbox.delivered' | 'session.inbox.cancelled'; data: { sessionID: string; inboxID: string } }
  | { type: 'session.step.started'; data: { sessionID: string; model: { id: string; providerID: string } } }
  | {
      type: 'session.tool.success';
      data: {
        sessionID: string;
        id: string;
        executed: boolean;
        content: Array<{ type: 'text'; text: string } | { type: 'file'; uri: string; mime: string; name?: string }>;
      };
    }
  | {
      type: 'session.tool.failed';
      data: {
        sessionID: string;
        id: string;
        executed: boolean;
        error: { type: string; message: string };
        content?: Array<{ type: 'text'; text: string }>;
      };
    }
  | { type: 'session.execution.interrupted'; data: { sessionID: string; reason: 'user' } }
  | { type: 'session.deleted'; data: { sessionID: string } }
  | { type: 'session.revert.committed'; data: { sessionID: string; to: string } }
  | {
      type: 'session.forked';
      data: { sessionID: string; parentID: string; boundary: { type: 'before' | 'through'; messageID: string } };
    }
  | { type: 'session.compaction.started'; data: { sessionID: string; reason: 'manual' | 'auto' } }
  | { type: 'session.compaction.ended'; data: { sessionID: string } }
  | { type: 'session.compaction.failed'; data: { sessionID: string } };

type SessionMessageStub = {
  id?: string;
  type: string;
  text?: string;
  files?: Array<{ data: string; mime: string; name?: string; source: { type: string } }>;
  content?: Array<
    | { type: 'text' | 'reasoning' }
    | {
        type: 'tool';
        id: string;
        executed?: boolean;
        state:
          | { status: 'completed'; content: Array<{ type: 'text'; text: string }> }
          | { status: 'error'; error: { type: string; message: string }; content?: Array<{ type: 'text'; text: string }> }
          | { status: 'running' };
      }
  >;
  native?: Record<string, unknown>;
};

type Harness = {
  context: Plugin.Context;
  storage: Map<string, unknown>;
  reloads: number;
  addedProviders: unknown[];
  aisdkHooks: {
    sdk?: ((input: AISDKHooks['sdk']) => void) | undefined;
    language?: ((input: AISDKHooks['language']) => void) | undefined;
  };
  sessionHooks: {
    'context'?: ((event: SessionHooks['context']) => Promise<void> | void) | undefined;
    'model.request'?: ((event: SessionHooks['model.request']) => Promise<void> | void) | undefined;
    'title'?: ((event: SessionHooks['title']) => Promise<void> | void) | undefined;
    'compaction'?: ((event: SessionHooks['compaction']) => Promise<void> | void) | undefined;
    'retry'?: ((event: SessionHooks['retry']) => void) | undefined;
  };
  emitEvent: (event: CompactionEvent) => void;
  failEvents: (error: Error) => void;
  setPermissionResult: (allow: boolean) => void;
  setSessionParent: (parentID: string | undefined) => void;
  setSessionTitle: (title: string | undefined) => void;
  setFailSessionUpdate: (fail: boolean) => void;
  updatedTitles: Array<{ sessionID: string; title: string | undefined }>;
  setSessionMessages: (messages: SessionMessageStub[] | Error) => void;
  callUsage: (input: unknown) => Promise<unknown>;
  usageEvents: unknown[];
  usageDisposals: () => number;
};

const cleanups: Array<() => Promise<void>> = [];

/**
 * Silences `console.warn`, which the plugin logs through: what tests expect (a refused permission, agy's stderr) and
 * what lands after a test (agy's exit, once its process is killed). Tests that check a log spy on it again.
 */
function silenceWarnings(): void {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
}

beforeAll(silenceWarnings);

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();

    await cleanup?.();
  }

  vi.restoreAllMocks();
  silenceWarnings();
});

function createHarness(
  overrides: {
    options?: Record<string, unknown>;
    initialStorage?: Record<string, unknown>;
    failStorageGet?: boolean;
    failStorageSet?: boolean;
    failTransform?: boolean;
    failReload?: boolean;
    registered?: unknown[];
    skills?: unknown[] | Error;
    noRpc?: boolean;
  } = {},
): Harness {
  const usageEvents: unknown[] = [];

  let usageHandler: ((input: unknown, context: unknown) => Promise<unknown>) | undefined;
  let usageDisposals = 0;

  const rpc = {
    register: (_definition: unknown, handlers: { usage: typeof usageHandler }) => {
      usageHandler = handlers.usage;

      return Promise.resolve({
        dispose: () => {
          usageDisposals += 1;

          return Promise.resolve();
        },
        events: {
          emit: (name: string, data: unknown) => {
            usageEvents.push({ name, data });

            return Promise.resolve();
          },
        },
      });
    },
  };

  const storage = new Map<string, unknown>(Object.entries(overrides.initialStorage ?? {}));
  const addedProviders: unknown[] = [];
  const aisdkHooks: Harness['aisdkHooks'] = {};
  const sessionHooks: Harness['sessionHooks'] = {};

  let allowPermission = true;
  let parentID: string | undefined;
  let sessionTitle: string | undefined;
  let failSessionUpdate = false;
  let sessionMessages: SessionMessageStub[] | Error = [];
  let reloads = 0;

  const updatedTitles: Array<{ sessionID: string; title: string | undefined }> = [];

  const eventQueue: CompactionEvent[] = [];

  let nextEvent: ((result: IteratorResult<CompactionEvent>) => void) | undefined;
  let rejectEvent: ((error: Error) => void) | undefined;

  const context = {
    options: {
      command: FAKE_AGY_BIN,
      args: [],
      idleTimeout: 0,
      ...overrides.options,
    },
    location: { directory: DIRECTORY },
    ...(overrides.noRpc ? {} : { rpc }),
    storage: {
      get: (key: string) =>
        overrides.failStorageGet ? Promise.reject(new Error('storage get failed')) : Promise.resolve(storage.get(key)),
      set: (key: string, value: unknown) => {
        if (overrides.failStorageSet) {
          return Promise.reject(new Error('storage set failed'));
        }

        storage.set(key, value);

        return Promise.resolve();
      },
    },
    permission: {
      assert: () => (allowPermission ? Promise.resolve() : Promise.reject(new Error('denied'))),
    },
    provider: {
      transform: async (fn: (editor: { add: (provider: unknown) => void }) => void) => {
        if (overrides.failTransform) {
          throw new Error('transform failed');
        }

        fn({ add: (provider) => addedProviders.push(provider) });
      },
      reload: () => {
        if (overrides.failReload) {
          return Promise.reject(new Error('reload failed'));
        }

        reloads += 1;

        return Promise.resolve();
      },
    },
    tool: {
      list: () => Promise.resolve(overrides.registered ?? []),
    },
    skill: {
      list: () =>
        overrides.skills instanceof Error
          ? Promise.reject(overrides.skills)
          : Promise.resolve({ data: overrides.skills ?? [] }),
    },
    aisdk: {
      hook: (name: 'sdk' | 'language', callback: unknown) => {
        if (name === 'sdk') {
          aisdkHooks.sdk = callback as Harness['aisdkHooks']['sdk'];
        } else {
          aisdkHooks.language = callback as Harness['aisdkHooks']['language'];
        }

        return Promise.resolve();
      },
    },
    session: {
      hook: (name: keyof Harness['sessionHooks'], callback: unknown) => {
        sessionHooks[name] = callback as never;

        return Promise.resolve();
      },
      get: () => Promise.resolve({ parentID, title: sessionTitle }),
      update: (input: { sessionID: string; title?: string }) => {
        if (failSessionUpdate) {
          return Promise.reject(new Error('update failed'));
        }

        sessionTitle = input.title;
        updatedTitles.push({ sessionID: input.sessionID, title: input.title });

        return Promise.resolve();
      },
      context: () => (sessionMessages instanceof Error ? Promise.reject(sessionMessages) : Promise.resolve(sessionMessages)),
    },
    event: {
      subscribe: ({ signal }: { signal: AbortSignal }) => ({
        [Symbol.asyncIterator]: () => ({
          next: () => {
            if (signal.aborted) {
              return Promise.reject(new Error('aborted'));
            }

            const queued = eventQueue.shift();

            if (queued) {
              return Promise.resolve({ value: queued, done: false });
            }

            return new Promise<IteratorResult<CompactionEvent>>((resolve, reject) => {
              const onAbort = () => {
                nextEvent = undefined;
                rejectEvent = undefined;
                reject(new Error('aborted'));
              };

              signal.addEventListener('abort', onAbort, { once: true });

              nextEvent = (result) => {
                signal.removeEventListener('abort', onAbort);
                resolve(result);
              };

              rejectEvent = (error) => {
                signal.removeEventListener('abort', onAbort);
                reject(error);
              };
            });
          },
        }),
      }),
    },
  } as unknown as Plugin.Context;

  return {
    context,
    storage,
    get reloads() {
      return reloads;
    },
    addedProviders,
    aisdkHooks,
    sessionHooks,
    emitEvent: (event) => {
      if (nextEvent) {
        const resolve = nextEvent;

        nextEvent = undefined;
        rejectEvent = undefined;
        resolve({ value: event, done: false });
      } else {
        eventQueue.push(event);
      }
    },
    failEvents: (error) => {
      const reject = rejectEvent;

      nextEvent = undefined;
      rejectEvent = undefined;
      reject?.(error);
    },
    setPermissionResult: (allow) => {
      allowPermission = allow;
    },
    setSessionParent: (next) => {
      parentID = next;
    },
    setSessionTitle: (next) => {
      sessionTitle = next;
    },
    setFailSessionUpdate: (fail) => {
      failSessionUpdate = fail;
    },
    updatedTitles,
    setSessionMessages: (messages) => {
      sessionMessages = messages;
    },
    callUsage: async (input) =>
      usageHandler?.(input, {
        signal: new AbortController().signal,
        error: (type: string, message: string, data: unknown) => ({ type, message, data }),
      }),
    usageEvents,
    usageDisposals: () => usageDisposals,
  };
}

async function collect(stream: ReadableStream<StreamPart>): Promise<StreamPart[]> {
  const parts: StreamPart[] = [];

  for await (const part of stream) {
    parts.push(part);
  }

  return parts;
}

const SKILL_TOOL = {
  type: 'function',
  name: 'skill',
  description: 'Load a skill',
  inputSchema: {
    type: 'object',
  },
} as const;

function skillContext(ids: string[], description = 'Private description'): SessionHooks['context'] {
  const entries = ids
    .map(
      (id) =>
        `  <skill>\n    <id>${id}</id>\n    <name>${id}</name>\n    <description>${description}</description>\n  </skill>`,
    )
    .join('\n');

  const instructions = [
    { key: 'other', text: '<available_skills>\n  <skill>\n    <id>denied</id>\n  </skill>\n</available_skills>' },
    { key: 'core/skill-guidance', text: `Private guidance\n<available_skills>\n${entries}\n</available_skills>` },
  ];

  return {
    sessionID: 'ses_skills' as SessionHooks['context']['sessionID'],
    agent: 'general' as SessionHooks['context']['agent'],
    model: { id: toModelId('gemini-4-neon'), providerID: toProviderId('antigravity') },
    options: {},
    system: [{ type: 'text', text: 'Private system prompt', metadata: { experimental: { instructions } } }],
    tools: { skill: { description: SKILL_TOOL.description, input: SKILL_TOOL.inputSchema } },
    messages: [],
  };
}

function checkpointCall(sessionID: string, summary = 'auto'): CallOptions {
  return {
    prompt: [
      { role: 'user', content: [{ type: 'text', text: `<conversation-checkpoint>${summary}</conversation-checkpoint>` }] },
    ],
    headers: { [SESSION_HEADER]: sessionID },
    tools: [SKILL_TOOL],
  };
}

function finishOf(parts: readonly StreamPart[]): unknown {
  return parts.find((part) => part.type === 'finish')?.providerMetadata;
}

function textOf(parts: readonly StreamPart[]): string {
  return parts.map((part) => (part.type === 'text-delta' ? part.delta : '')).join('');
}

async function terminal404(autoRetry?: boolean): Promise<StreamPart[]> {
  const harness = createHarness({ options: { autoRetry } });

  cleanups.push(await setup(harness.context));

  const turn = await languageModelOf(harness)?.doStream({
    prompt: [{ role: 'user', content: [{ type: 'text', text: 'terminal-404' }] }],
    headers: { [SESSION_HEADER]: 'ses_warning' },
  });

  return turn ? collect(turn.stream) : [];
}

function languageModelOf(harness: Harness): LanguageModel | undefined {
  const input = { model: { id: 'gemini-4-neon' } } as AISDKHooks['language'];

  harness.aisdkHooks.language?.(input);

  return input.language;
}

describe('setup', () => {
  it('discovers models on first start, wires all hooks, runs turns with permissions and compacts', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const harness = createHarness({ options: { autoCompact: '80%' } });
    const cleanup = await setup(harness.context);

    cleanups.push(cleanup);

    expect(harness.addedProviders).toHaveLength(1);
    expect(harness.reloads).toBe(1);

    expect(harness.storage.get('catalog')).toMatchObject({
      models: [
        { id: 'gemini-4-neon', name: 'Gemini 4 Neon', thoughtLevels: ['low', 'high', 'xhigh'] },
        { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', thoughtLevels: ['low', 'high'] },
      ],
    });

    // sdk and language hooks return the same cached LanguageModel instance.
    const sdkInput = {} as AISDKHooks['sdk'];

    harness.aisdkHooks.sdk?.(sdkInput);

    const modelA = sdkInput.sdk?.languageModel('gemini-4-neon');
    const langInput = { model: { id: 'gemini-4-neon' } } as AISDKHooks['language'];

    harness.aisdkHooks.language?.(langInput);

    expect(modelA).toBeDefined();
    expect(langInput.language).toBe(modelA);

    // model.request hook: refuses generate and subagents, sets session and valid variant headers.
    await expect(
      harness.sessionHooks['model.request']?.({
        kind: 'generate',
        sessionID: 'ses_1',
        headers: {},
        model: {},
      } as unknown as SessionHooks['model.request']),
    ).rejects.toThrow('background generation');

    harness.setSessionParent('ses_parent');

    await expect(
      harness.sessionHooks['model.request']?.({
        kind: 'primary',
        sessionID: 'ses_sub',
        headers: {},
        model: {},
      } as unknown as SessionHooks['model.request']),
    ).rejects.toThrow('subagents');

    harness.setSessionParent(undefined);

    const primaryEvent = {
      kind: 'primary',
      sessionID: 'ses_1',
      headers: {},
      model: { id: 'gemini-4-neon', variant: 'high' },
    } as unknown as SessionHooks['model.request'];

    await harness.sessionHooks['model.request']?.(primaryEvent);
    expect(primaryEvent.headers).toEqual({ [SESSION_HEADER]: 'ses_1', [VARIANT_HEADER]: 'high' });

    const titleRequestEvent = {
      kind: 'title',
      sessionID: 'ses_1',
      headers: {},
      model: { id: 'gemini-4-neon', variant: 'default' },
    } as unknown as SessionHooks['model.request'];

    await harness.sessionHooks['model.request']?.(titleRequestEvent);
    expect(titleRequestEvent.headers).toEqual({ [SESSION_HEADER]: 'ses_1' });

    // retry hook disables automatic retries.
    const retryEvent = {} as SessionHooks['retry'];

    harness.sessionHooks.retry?.(retryEvent);
    expect(retryEvent.decision).toEqual({ retry: false });

    // title hook: short message, long truncated message, fallback when empty, and error fallback.
    harness.setSessionMessages([
      { type: 'assistant', text: 'ignored' },
      { type: 'user', text: '   ' },
      { type: 'user', text: '  Fix the tests  ' },
    ]);

    const shortTitle = { sessionID: 'ses_1' } as SessionHooks['title'];

    await harness.sessionHooks.title?.(shortTitle);
    expect(shortTitle.result).toBe('Fix the tests');

    harness.setSessionMessages([{ type: 'user', text: 'A'.repeat(80) }]);

    const longTitle = { sessionID: 'ses_1' } as SessionHooks['title'];

    await harness.sessionHooks.title?.(longTitle);
    expect(longTitle.result).toBe(`${'A'.repeat(59)}…`);

    harness.setSessionMessages([]);

    const emptyTitle = { sessionID: 'ses_1' } as SessionHooks['title'];

    await harness.sessionHooks.title?.(emptyTitle);
    expect(emptyTitle.result).toBe('Antigravity session');

    harness.setSessionMessages(new Error('cannot read'));

    const failedTitle = { sessionID: 'ses_1' } as SessionHooks['title'];

    await harness.sessionHooks.title?.(failedTitle);
    expect(failedTitle.result).toBe('Antigravity session');

    // Run a turn with permission allowed, then a turn with permission denied (covers both branches + learnContextWindow + learnSessionId).
    const firstTurn = await modelA?.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'needs permission' }] }],
      headers: { [SESSION_HEADER]: 'ses_1' },
    });

    if (firstTurn) {
      await collect(firstTurn.stream);
    }

    harness.setPermissionResult(false);

    const secondTurn = await modelA?.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'needs permission' }] }],
      headers: { [SESSION_HEADER]: 'ses_1' },
    });

    // The refused command's result says why OpenCode refused it, before agy's own "user denied".
    expect(secondTurn ? await collect(secondTurn.stream) : []).toContainEqual(
      expect.objectContaining({
        type: 'tool-result',
        toolCallId: 'perm-1',
        result: { output: 'OpenCode refused this call: denied\n\nuser denied permission to run command: rm -rf build' },
        isError: true,
      }),
    );

    // Compaction hook: auto stays local; manual on unknown session stays local; manual on active session runs /compact.
    harness.emitEvent({ type: 'session.compaction.started', data: { sessionID: 'ses_1', reason: 'auto' } });

    const autoCompact = { sessionID: 'ses_1' } as SessionHooks['compaction'];

    await harness.sessionHooks.compaction?.(autoCompact);
    expect(autoCompact.result?.summary).toContain('keeps the context');

    harness.emitEvent({ type: 'session.compaction.started', data: { sessionID: 'ses_unknown', reason: 'manual' } });

    const unknownCompact = { sessionID: 'ses_unknown' } as SessionHooks['compaction'];

    await harness.sessionHooks.compaction?.(unknownCompact);
    expect(unknownCompact.result?.summary).toContain('keeps the context');

    harness.emitEvent({ type: 'session.compaction.started', data: { sessionID: 'ses_1', reason: 'manual' } });

    const manualCompact = { sessionID: 'ses_1' } as SessionHooks['compaction'];

    await harness.sessionHooks.compaction?.(manualCompact);
    expect(manualCompact.result?.summary).toContain('Conversation compacted.');

    harness.emitEvent({ type: 'session.compaction.ended', data: { sessionID: 'ses_1' } });
  });

  it('recovers only delivered input when OpenCode applies a precomputed summary without running the hook again', async () => {
    const sessionID = 'ses_precomputed';
    const harness = createHarness();

    cleanups.push(await setup(harness.context));

    const model = languageModelOf(harness);

    const checkpoint: CallOptions = {
      prompt: [{ role: 'user', content: [{ type: 'text', text: '<conversation-checkpoint>x</conversation-checkpoint>' }] }],
      headers: { [SESSION_HEADER]: sessionID },
    };

    function enqueue(inboxID: string, text: string, type: 'user' | 'synthetic' | 'compaction' = 'user'): void {
      harness.emitEvent({ type: 'session.inbox.enqueued', data: { sessionID, inboxID, item: { type, payload: { text } } } });
    }

    function deliver(inboxID: string): void {
      harness.emitEvent({ type: 'session.inbox.delivered', data: { sessionID, inboxID } });
    }

    async function compact(): Promise<void> {
      harness.emitEvent({ type: 'session.compaction.started', data: { sessionID, reason: 'auto' } });
      harness.emitEvent({ type: 'session.compaction.ended', data: { sessionID } });
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    enqueue('first', 'initial');
    deliver('first');

    const first = await model?.doStream({
      ...checkpoint,
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'initial' }] }],
    });

    expect(textOf(first ? await collect(first.stream) : [])).toContain('echo: initial');
    enqueue('old', 'already answered');
    deliver('old');

    harness.emitEvent({
      type: 'session.step.started',
      data: { sessionID, model: { id: 'gemini-4-neon', providerID: 'antigravity' } },
    });

    enqueue('control', '', 'compaction');
    deliver('control');
    enqueue('queued', 'future');
    enqueue('cancelled', 'withdrawn');

    harness.emitEvent({ type: 'session.inbox.cancelled', data: { sessionID, inboxID: 'cancelled' } });

    enqueue('a', 'first line');
    enqueue('b', 'second line');
    deliver('a');
    deliver('b');

    await compact();

    const recovered = await model?.doStream(checkpoint);
    const text = textOf(recovered ? await collect(recovered.stream) : []);

    expect(text).toMatch(/first line[\s\S]*second line/);
    expect(text).not.toMatch(/already answered|future|withdrawn/);
    await expect(model?.doStream(checkpoint)).rejects.toThrow('new user input');

    enqueue('notice', 'background job finished', 'synthetic');
    deliver('notice');
    await compact();
    await expect(model?.doStream(checkpoint)).rejects.toThrow('new user input');

    deliver('queued');
    await compact();

    const later = await model?.doStream(checkpoint);

    expect(textOf(later ? await collect(later.stream) : [])).toContain('echo: future');
  });

  it('waits for the compaction events when the model call arrives before them', async () => {
    const sessionID = 'ses_early';
    const harness = createHarness();

    cleanups.push(await setup(harness.context));

    const model = languageModelOf(harness);

    if (!model) {
      throw new Error('setup registered no language model');
    }

    const checkpoint: CallOptions = {
      prompt: [{ role: 'user', content: [{ type: 'text', text: '<conversation-checkpoint>x</conversation-checkpoint>' }] }],
      headers: { [SESSION_HEADER]: sessionID },
    };

    const first = await model.doStream({ ...checkpoint, prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] });

    await collect(first.stream);
    await vi.waitFor(() => expect(harness.storage.get('sessions')).toHaveProperty(sessionID));

    // OpenCode applied a summary prepared in the background: the model calls start before its events reach the plugin.
    const calls = [model.doStream(checkpoint), model.doStream(checkpoint)];

    harness.emitEvent({
      type: 'session.inbox.enqueued',
      data: { sessionID, inboxID: 'late', item: { type: 'user', payload: { text: 'o?' } } },
    });

    harness.emitEvent({ type: 'session.inbox.delivered', data: { sessionID, inboxID: 'late' } });
    harness.emitEvent({ type: 'session.compaction.started', data: { sessionID, reason: 'auto' } });

    const settled = await Promise.allSettled(calls);
    const answered = settled.filter((call) => call.status === 'fulfilled');

    // Both calls wake up; only one can take the input, and the other is refused as before.
    expect(settled.filter((call) => call.status === 'rejected')).toHaveLength(1);
    expect(answered).toHaveLength(1);

    const stream = answered[0]?.status === 'fulfilled' ? answered[0].value.stream : undefined;

    expect(textOf(stream ? await collect(stream) : [])).toContain('echo: o?');
  });

  it('discards the pending user input of a failed compaction', async () => {
    const harness = createHarness();
    const sessionID = 'ses_failed';

    cleanups.push(await setup(harness.context));
    harness.setSessionMessages([{ type: 'user', text: 'stale' }]);
    harness.emitEvent({ type: 'session.compaction.started', data: { sessionID, reason: 'auto' } });

    await harness.sessionHooks.compaction?.({ sessionID } as SessionHooks['compaction']);

    harness.emitEvent({ type: 'session.compaction.failed', data: { sessionID } });

    await new Promise<void>((resolve) => setImmediate(resolve));

    await expect(
      languageModelOf(harness)?.doStream({
        prompt: [{ role: 'user', content: [{ type: 'text', text: '<conversation-checkpoint>x</conversation-checkpoint>' }] }],
        headers: { [SESSION_HEADER]: sessionID },
      }),
    ).rejects.toThrow('new user input');
  });

  it('sends agy the message that started an automatic compaction, which OpenCode then sends only in its checkpoint', async () => {
    const harness = createHarness();

    cleanups.push(await setup(harness.context));

    // OpenCode 2.5.1: the turn that failed, then the user's next message, which starts the compaction.
    harness.setSessionMessages([
      { type: 'user', text: 'work on the SDK' },
      { type: 'assistant' },
      { type: 'idle' },
      { type: 'synthetic', id: 'msg_step', text: 'private step context' },
      { type: 'user', text: 'o?' },
      { type: 'synthetic', id: 'msg_after', text: 'after compaction' },
    ]);

    harness.emitEvent({ type: 'session.compaction.started', data: { sessionID: 'ses_auto', reason: 'auto' } });

    const compaction = { sessionID: 'ses_auto' } as SessionHooks['compaction'];

    await harness.sessionHooks.compaction?.(compaction);

    expect(compaction.result?.summary).toContain('keeps the context');

    const turn = await languageModelOf(harness)?.doStream({
      prompt: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: '<conversation-checkpoint>\n<recent-context>\n[User]: o?\n</recent-context>\n</conversation-checkpoint>',
            },
          ],
        },
      ],
      headers: { [SESSION_HEADER]: 'ses_auto' },
    });

    const answer = textOf(turn ? await collect(turn.stream) : []);

    expect(answer).toContain('echo: o?');
    expect(answer).not.toContain('after compaction');

    // Nothing waits when the last message is the assistant's, nor for a session OpenCode deleted.
    harness.setSessionMessages([{ type: 'user', text: 'o?' }, { type: 'assistant' }]);
    harness.emitEvent({ type: 'session.compaction.started', data: { sessionID: 'ses_answered', reason: 'auto' } });
    await harness.sessionHooks.compaction?.({ sessionID: 'ses_answered' } as SessionHooks['compaction']);

    harness.setSessionMessages([{ type: 'user', text: 'gone' }]);
    harness.emitEvent({ type: 'session.compaction.started', data: { sessionID: 'ses_gone', reason: 'auto' } });
    await harness.sessionHooks.compaction?.({ sessionID: 'ses_gone' } as SessionHooks['compaction']);
    harness.emitEvent({ type: 'session.deleted', data: { sessionID: 'ses_gone' } });

    await new Promise((resolve) => setTimeout(resolve, 20));

    for (const sessionID of ['ses_answered', 'ses_gone']) {
      await expect(
        languageModelOf(harness)?.doStream({
          prompt: [{ role: 'user', content: [{ type: 'text', text: '<conversation-checkpoint>x</conversation-checkpoint>' }] }],
          headers: { [SESSION_HEADER]: sessionID },
        }),
      ).rejects.toThrow('new user input');
    }
  });

  it("allows agy's calls to the session's bridged tools at once, and asks OpenCode for any other tool", async () => {
    const harness = createHarness();

    cleanups.push(await setup(harness.context));
    harness.setPermissionResult(false);

    const model = languageModelOf(harness);

    const ask = async (text: string) => {
      const turn = await model?.doStream({
        prompt: [{ role: 'user', content: [{ type: 'text', text }] }],
        headers: { [SESSION_HEADER]: 'ses_bridge' },
        tools: [SKILL_TOOL],
      });

      return textOf(turn ? await collect(turn.stream) : []);
    };

    expect(await ask('bridged-permission')).toContain('permission: yes.');
    expect(await ask('bridged-permission disambiguated')).toContain('permission: yes.');
    // `mcp_opencode_db_query` comes from another server (say `opencode_db`): OpenCode's rules decide.
    expect(await ask('bridged-permission db_query')).toContain('permission: no.');

    // No turn is parked: the interruption changes nothing, and the session runs its next turn.
    harness.emitEvent({ type: 'session.execution.interrupted', data: { sessionID: 'ses_bridge', reason: 'user' } });

    expect(await ask('again')).toContain('echo: again');
  });

  it('asks OpenCode for a bridge-named tool when the session has no bridge', async () => {
    const harness = createHarness();

    cleanups.push(await setup(harness.context));
    harness.setPermissionResult(false);

    const turn = await languageModelOf(harness)?.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'bridged-permission' }] }],
      headers: { [SESSION_HEADER]: 'ses_plain' },
    });

    expect(textOf(turn ? await collect(turn.stream) : [])).toContain('permission: no.');
  });

  it('cancels a turn parked on an OpenCode tool before it runs a compaction the user asked for', async () => {
    const harness = createHarness();

    cleanups.push(await setup(harness.context));

    const model = languageModelOf(harness);
    const first: CallOptions = {
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'use-opencode:skill' }] }],
      headers: { [SESSION_HEADER]: 'ses_compact' },
      tools: [SKILL_TOOL],
    };

    const parked = await model?.doStream(first);
    const toolCall = (parked ? await collect(parked.stream) : []).find((part) => part.type === 'tool-call');
    const toolCallId = toolCall?.type === 'tool-call' ? toolCall.toolCallId : '';

    expect(toolCallId).toMatch(/^opencode-/);

    harness.emitEvent({ type: 'session.compaction.started', data: { sessionID: 'ses_compact', reason: 'manual' } });

    const compaction = { sessionID: 'ses_compact' } as SessionHooks['compaction'];

    await harness.sessionHooks.compaction?.(compaction);

    expect(compaction.result?.summary).toContain('Conversation compacted.');

    // The parked turn is gone: its late result continues nothing.
    const late = await model?.doStream({
      ...first,
      prompt: [
        ...first.prompt,
        { role: 'assistant', content: [{ type: 'tool-call', toolCallId, toolName: 'skill', input: {} }] },
        {
          role: 'tool',
          content: [{ type: 'tool-result', toolCallId, toolName: 'skill', output: { type: 'text', value: 'x' } }],
        },
      ],
    });

    expect((late ? await collect(late.stream) : []).map((part) => part.type)).toEqual(['stream-start', 'finish']);
  });

  it('ends cleanly when OpenCode follows a mid-turn manual compaction with a checkpoint-only step', async () => {
    const harness = createHarness();

    cleanups.push(await setup(harness.context));

    const model = languageModelOf(harness);
    const sessionID = 'ses_compact_checkpoint';

    const checkpoint: CallOptions = {
      prompt: [
        { role: 'user', content: [{ type: 'text', text: '<conversation-checkpoint>compacted</conversation-checkpoint>' }] },
      ],
      headers: { [SESSION_HEADER]: sessionID },
      tools: [SKILL_TOOL],
    };

    const parked = await model?.doStream({
      ...checkpoint,
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'use-opencode:skill' }] }],
    });

    expect((parked ? await collect(parked.stream) : []).some((part) => part.type === 'tool-call')).toBe(true);

    harness.emitEvent({ type: 'session.compaction.started', data: { sessionID, reason: 'manual' } });

    const compaction = { sessionID } as SessionHooks['compaction'];

    await harness.sessionHooks.compaction?.(compaction);

    expect(compaction.result?.summary).toContain('Conversation compacted.');

    // OpenCode emits session.step.started for the follow-up antigravity step before calling doStream.
    harness.emitEvent({ type: 'session.compaction.ended', data: { sessionID } });
    harness.emitEvent({
      type: 'session.step.started',
      data: { sessionID, model: { id: 'gemini-4-neon', providerID: 'antigravity' } },
    });

    await new Promise<void>((resolve) => setImmediate(resolve));

    const followUp = await model?.doStream(checkpoint);
    const parts = followUp ? await collect(followUp.stream) : [];

    expect(parts.map((part) => part.type)).toEqual(['stream-start', 'text-start', 'text-delta', 'text-end', 'finish']);
    expect(textOf(parts)).toContain('Compacted the conversation');

    // The settled marker is consumed once; a later checkpoint-only call is refused as before.
    await expect(model?.doStream(checkpoint)).rejects.toThrow('new user input');
  });

  it('discards manual recovery when execution stops during /compact', async () => {
    const harness = createHarness();
    const sessionID = 'ses_stopped_during_compact';

    cleanups.push(await setup(harness.context));

    const model = languageModelOf(harness);
    const checkpoint = checkpointCall(sessionID);

    const parked = await model?.doStream({
      ...checkpoint,
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'use-opencode:skill' }] }],
    });

    expect(parked && (await collect(parked.stream)).some((part) => part.type === 'tool-call')).toBe(true);

    const { compactAgySession } = compactionModule;

    vi.spyOn(compactionModule, 'compactAgySession').mockImplementationOnce((session) => {
      const running = compactAgySession(session);

      harness.emitEvent({ type: 'session.execution.interrupted', data: { sessionID, reason: 'user' } });

      return running;
    });

    harness.emitEvent({ type: 'session.compaction.started', data: { sessionID, reason: 'manual' } });
    await harness.sessionHooks.compaction?.({ sessionID } as SessionHooks['compaction']);

    await expect(model?.doStream(checkpoint)).rejects.toThrow('new user input');
  });

  it('combines partial tool events with the stored results of parallel calls during compaction', async () => {
    const harness = createHarness();
    const sessionID = 'ses_parallel';

    cleanups.push(await setup(harness.context));

    const model = languageModelOf(harness);
    const checkpoint = checkpointCall(sessionID);

    const parked = await model?.doStream({
      ...checkpoint,
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'parallel use-opencode:skill' }] }],
    });

    const calls = parked ? (await collect(parked.stream)).filter((part) => part.type === 'tool-call') : [];

    const [first, second] = calls;

    if (!first || !second) {
      throw new Error('Expected two parallel calls');
    }

    harness.emitEvent({
      type: 'session.tool.success',
      data: { sessionID, id: first.toolCallId, executed: false, content: [{ type: 'text', text: 'first' }] },
    });
    harness.setSessionMessages([
      {
        type: 'assistant',
        content: [
          { type: 'tool', id: first.toolCallId, state: { status: 'completed', content: [{ type: 'text', text: 'first' }] } },
          {
            type: 'tool',
            id: second.toolCallId,
            state: { status: 'error', error: { type: 'permission.denied', message: 'denied' } },
          },
        ],
      },
    ]);
    harness.emitEvent({ type: 'session.compaction.started', data: { sessionID, reason: 'auto' } });
    await harness.sessionHooks.compaction?.({ sessionID } as SessionHooks['compaction']);

    const resumed = await model?.doStream(checkpoint);

    expect(resumed && textOf(await collect(resumed.stream))).toBe('tool result: first\ntool error: denied\n');
  });

  it('recovers bridged tool results across an automatic compaction (precomputed or foreground)', async () => {
    const harness = createHarness();

    cleanups.push(await setup(harness.context));

    const model = languageModelOf(harness);

    async function park(sessionID: string): Promise<string> {
      const stream = await model?.doStream({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'use-opencode:skill' }] }],
        headers: { [SESSION_HEADER]: sessionID },
        tools: [SKILL_TOOL],
      });

      const call = (stream ? await collect(stream.stream) : []).find((part) => part.type === 'tool-call');

      return call?.type === 'tool-call' ? call.toolCallId : '';
    }

    // 1. Precomputed summary: tool settlement events arrive before compaction without calling the compaction hook.
    const successId = await park('ses_auto_tool_ok');

    harness.emitEvent({
      type: 'session.tool.success',
      data: { sessionID: 'ses_auto_tool_ok', id: 'agy-own', executed: true, content: [{ type: 'text', text: 'ignored' }] },
    });
    harness.emitEvent({
      type: 'session.tool.success',
      data: { sessionID: 'ses_auto_tool_ok', id: successId, executed: false, content: [{ type: 'text', text: 'event ok' }] },
    });
    harness.emitEvent({ type: 'session.compaction.started', data: { sessionID: 'ses_auto_tool_ok', reason: 'auto' } });
    harness.emitEvent({ type: 'session.compaction.ended', data: { sessionID: 'ses_auto_tool_ok' } });

    await new Promise<void>((resolve) => setImmediate(resolve));

    const resumedOk = await model?.doStream(checkpointCall('ses_auto_tool_ok'));

    expect(textOf(resumedOk ? await collect(resumedOk.stream) : [])).toContain('tool result: event ok');

    // 2. Precomputed summary with a failed bridged tool.
    const failedId = await park('ses_auto_tool_fail');

    harness.emitEvent({
      type: 'session.tool.failed',
      data: {
        sessionID: 'ses_auto_tool_fail',
        id: failedId,
        executed: false,
        error: { type: 'tool.execution', message: 'tool broke' },
      },
    });
    harness.emitEvent({ type: 'session.compaction.started', data: { sessionID: 'ses_auto_tool_fail', reason: 'auto' } });

    await new Promise<void>((resolve) => setImmediate(resolve));

    const resumedFail = await model?.doStream(checkpointCall('ses_auto_tool_fail'));

    expect(textOf(resumedFail ? await collect(resumedFail.stream) : [])).toContain('tool error: tool broke');

    // 3. Foreground compaction hook falls back to ctx.session.context when tool events have not arrived yet.
    const storedId = await park('ses_auto_tool_ctx');

    harness.setSessionMessages([
      {
        type: 'assistant',
        content: [
          {
            type: 'tool',
            id: storedId,
            executed: false,
            state: { status: 'completed', content: [{ type: 'text', text: 'from context' }] },
          },
        ],
      },
    ]);
    harness.emitEvent({ type: 'session.compaction.started', data: { sessionID: 'ses_auto_tool_ctx', reason: 'auto' } });

    await harness.sessionHooks.compaction?.({ sessionID: 'ses_auto_tool_ctx' } as SessionHooks['compaction']);

    const resumedCtx = await model?.doStream(checkpointCall('ses_auto_tool_ctx'));

    expect(textOf(resumedCtx ? await collect(resumedCtx.stream) : [])).toContain('tool result: from context');

    // 4. Foreground compaction hook keeps tool results already collected from events when no user input follows.
    const keptId = await park('ses_auto_tool_keep');

    harness.setSessionMessages([{ type: 'assistant' }]);
    harness.emitEvent({
      type: 'session.tool.success',
      data: { sessionID: 'ses_auto_tool_keep', id: keptId, executed: false, content: [{ type: 'text', text: 'kept' }] },
    });
    harness.emitEvent({ type: 'session.compaction.started', data: { sessionID: 'ses_auto_tool_keep', reason: 'auto' } });

    await harness.sessionHooks.compaction?.({ sessionID: 'ses_auto_tool_keep' } as SessionHooks['compaction']);

    const resumedKept = await model?.doStream(checkpointCall('ses_auto_tool_keep'));

    expect(textOf(resumedKept ? await collect(resumedKept.stream) : [])).toContain('tool result: kept');

    // 5. New input already delivered to the session wins over older tool results in the stored history.
    const sessionID = 'ses_new_input';
    const id = await park(sessionID);

    harness.emitEvent({
      type: 'session.inbox.enqueued',
      data: { sessionID, inboxID: 'new', item: { type: 'user', payload: { text: 'change course' } } },
    });
    harness.emitEvent({ type: 'session.inbox.delivered', data: { sessionID, inboxID: 'new' } });
    harness.setSessionMessages([
      {
        type: 'assistant',
        content: [{ type: 'tool', id, state: { status: 'completed', content: [{ type: 'text', text: 'old' }] } }],
      },
    ]);
    harness.emitEvent({ type: 'session.compaction.started', data: { sessionID, reason: 'auto' } });
    await harness.sessionHooks.compaction?.({ sessionID } as SessionHooks['compaction']);

    const changed = await model?.doStream(checkpointCall(sessionID));

    expect(changed && textOf(await collect(changed.stream))).toContain('echo: change course');

    // 6. Switching to another provider discards any pending recovery.
    const otherId = await park('ses_auto_other_provider');

    harness.emitEvent({
      type: 'session.tool.success',
      data: { sessionID: 'ses_auto_other_provider', id: otherId, executed: false, content: [{ type: 'text', text: 'x' }] },
    });
    harness.emitEvent({ type: 'session.compaction.started', data: { sessionID: 'ses_auto_other_provider', reason: 'auto' } });
    harness.emitEvent({
      type: 'session.step.started',
      data: { sessionID: 'ses_auto_other_provider', model: { id: 'gpt-5', providerID: 'openai' } },
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    await expect(model?.doStream(checkpointCall('ses_auto_other_provider'))).rejects.toThrow('new user input');
  });

  it('ends the parked turn of a deleted session, closes its agy session and drops its saved ACP session ID', async () => {
    const harness = createHarness();

    cleanups.push(await setup(harness.context));

    const model = languageModelOf(harness);

    const first: CallOptions = {
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'use-opencode:skill' }] }],
      headers: { [SESSION_HEADER]: 'ses_deleted' },
      tools: [SKILL_TOOL],
    };

    const parked = await model?.doStream(first);
    const toolCall = (parked ? await collect(parked.stream) : []).find((part) => part.type === 'tool-call');
    const toolCallId = toolCall?.type === 'tool-call' ? toolCall.toolCallId : '';

    await vi.waitFor(() => expect(harness.storage.get('sessions')).toHaveProperty('ses_deleted'));

    // An unknown session is deleted as well: nothing of it is saved or open.
    harness.emitEvent({ type: 'session.deleted', data: { sessionID: 'ses_unknown' } });
    harness.emitEvent({ type: 'session.deleted', data: { sessionID: 'ses_deleted' } });

    await vi.waitFor(() => expect(harness.storage.get('sessions')).not.toHaveProperty('ses_deleted'));

    // The parked turn is gone: its late result continues nothing.
    const late = await model?.doStream({
      ...first,
      prompt: [
        ...first.prompt,
        { role: 'assistant', content: [{ type: 'tool-call', toolCallId, toolName: 'skill', input: {} }] },
        {
          role: 'tool',
          content: [{ type: 'tool-result', toolCallId, toolName: 'skill', output: { type: 'text', value: 'x' } }],
        },
      ],
    });

    expect((late ? await collect(late.stream) : []).map((part) => part.type)).toEqual(['stream-start', 'finish']);
  });

  it.each([
    { mode: 'legacy', options: { toolsPrompt: '  Ask me with question.  ' }, expected: 'Ask me with question.' },
    {
      mode: 'append',
      options: { toolsPromptMode: 'append', toolsPromptText: '  Use pnpm.\nReply in Spanish.  ', toolsPrompt: false },
      expected: `${TOOLS_RULES}\n\nUse pnpm.\nReply in Spanish.`,
    },
    {
      mode: 'override',
      options: { toolsPromptMode: 'override', toolsPromptText: '  Use pnpm.  ', toolsPrompt: 'Old rules' },
      expected: 'Use pnpm.',
    },
  ])('sends the $mode guidance to a new session with the bridge', async ({ options, expected }) => {
    const harness = createHarness({ options });

    cleanups.push(await setup(harness.context));

    const turn = await languageModelOf(harness)?.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'show-append' }] }],
      headers: { [SESSION_HEADER]: 'ses_prompt' },
      tools: [SKILL_TOOL],
    });

    expect(textOf(turn ? await collect(turn.stream) : [])).toBe(`append: ${expected}`);
  });

  it('fails a terminal 404 by default and retains the partial answer, usage and fork point', async () => {
    const parts = await terminal404();
    const finish = parts.find((part) => part.type === 'finish');

    expect(textOf(parts)).toContain('Partial answer.');
    expect(textOf(parts)).not.toContain('echo: continue');
    expect(finish?.providerMetadata?.['antigravity']).toMatchObject({ messageId: expect.stringMatching(/^step-/) });
    expect(finish?.usage.inputTokens.total).toBe(123);
    expect(finish?.finishReason.unified).toBe('error');
    expect(parts.at(-1)).toEqual({
      type: 'error',
      error: new Error('⚠ NOT_FOUND (code 404): Requested entity was not found.'),
    });
  });

  it('visibly continues the same turn after a terminal 404 when autoRetry is enabled', async () => {
    const parts = await terminal404(true);

    expect(textOf(parts)).toContain('Continuing once');
    expect(textOf(parts)).toContain('echo: continue');
    expect(parts.filter((part) => part.type === 'finish')).toHaveLength(1);
    expect(parts.at(-1)).toMatchObject({ type: 'finish', finishReason: { unified: 'stop' } });
  });

  it('passes only a variant supported by the selected model, including after a restart', async () => {
    const initial = createHarness();

    cleanups.push(await setup(initial.context));

    const restored = createHarness({ initialStorage: { catalog: initial.storage.get('catalog') } });

    cleanups.push(await setup(restored.context));
    expect(restored.reloads).toBe(0);

    for (const harness of [initial, restored]) {
      for (const id of ['gemini-4-neon', 'gemini-3.8-flash']) {
        const event = {
          kind: 'primary',
          sessionID: 'ses_variant',
          headers: {},
          model: { id, variant: 'xhigh' },
        } as unknown as SessionHooks['model.request'];

        await harness.sessionHooks['model.request']?.(event);
        expect(event.headers[VARIANT_HEADER]).toBe(id === 'gemini-4-neon' ? 'xhigh' : undefined);
      }
    }
  });

  it('allows delegated tasks in a child session while excluding automations and background generation', async () => {
    const harness = createHarness({ options: { allowSubagents: true } });

    cleanups.push(await setup(harness.context));
    harness.setSessionParent('ses_parent');

    const event = {
      kind: 'primary',
      sessionID: 'ses_child',
      agent: 'general',
      headers: {},
      model: { id: 'gemini-4-neon', variant: 'high' },
    } as unknown as SessionHooks['model.request'];

    await harness.sessionHooks['model.request']?.(event);
    expect(event.headers).toEqual({ [SESSION_HEADER]: 'ses_child', [VARIANT_HEADER]: 'high' });

    await expect(harness.sessionHooks['model.request']?.({ ...event, kind: 'generate', headers: {} })).rejects.toThrow(
      'background generation',
    );

    const scheduled = {
      role: 'user',
      metadata: { source: 'automation', automation: { id: 'aut_1', trigger: 'schedule' } },
      content: [{ type: 'text', text: 'scheduled review' }],
    } as const;

    const delegated = {
      role: 'user',
      content: [{ type: 'text', text: 'review this change' }],
    } as const;

    const context: SessionHooks['context'] = {
      sessionID: event.sessionID,
      agent: event.agent,
      model: event.model,
      system: [],
      options: {},
      tools: {},
      messages: [scheduled, delegated],
    };

    await harness.sessionHooks.context?.(context);

    expect(context.messages).toEqual([delegated]);

    context.messages = [scheduled];
    await harness.sessionHooks.context?.(context);

    expect(context.messages).toEqual([]);
  });

  it('checks a cached variant against the live selector on the first resumed turn', async () => {
    const harness = createHarness({
      initialStorage: {
        catalog: {
          models: [{ id: 'gemini-3.8-flash', name: 'Flash', thoughtLevels: ['low', 'high', 'xhigh'] }],
        },
        sessions: { ses_stale: 'fake-session-previous' },
      },
    });

    cleanups.push(await setup(harness.context));

    const event = {
      kind: 'primary',
      sessionID: 'ses_stale',
      headers: {},
      model: { id: 'gemini-3.8-flash', variant: 'xhigh' },
    } as unknown as SessionHooks['model.request'];

    await harness.sessionHooks['model.request']?.(event);
    expect(event.headers[VARIANT_HEADER]).toBe('xhigh');

    const input = { model: { id: 'gemini-3.8-flash' } } as AISDKHooks['language'];

    harness.aisdkHooks.language?.(input);

    const turn = await input.language?.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      headers: event.headers,
    });

    expect(textOf(turn ? await collect(turn.stream) : [])).toContain('"thought_level":"low"');
    expect(harness.storage.get('sessions')).toEqual({ ses_stale: 'fake-session-previous' });
  });

  it('refreshes global levels on upgrade and keeps learned context windows by model ID', async () => {
    const harness = createHarness({
      initialStorage: {
        catalog: {
          models: [{ id: 'gemini-3.8-flash', name: 'Flash', contextWindow: 2_097_152 }],
          thoughtLevels: ['low', 'high', 'xhigh'],
        },
      },
    });

    cleanups.push(await setup(harness.context));

    expect(harness.reloads).toBe(1);
    expect(harness.storage.get('catalog')).toMatchObject({
      models: [{ id: 'gemini-4-neon' }, { id: 'gemini-3.8-flash', contextWindow: 2_097_152, thoughtLevels: ['low', 'high'] }],
    });
  });

  it('registers and runs only Gemini models by default, and every model agy offers with models set to all', async () => {
    const gemini = createHarness();

    cleanups.push(await setup(gemini.context));

    const claudeInput = { model: { id: 'claude-opus-5-5' } } as AISDKHooks['language'];

    gemini.aisdkHooks.language?.(claudeInput);

    await expect(
      claudeInput.language?.doStream({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
        headers: { [SESSION_HEADER]: 'ses_claude' },
      }),
    ).rejects.toThrow('`models` option is "all"');

    const all = createHarness({ options: { models: 'all' } });

    cleanups.push(await setup(all.context));

    expect(all.storage.get('catalog')).toMatchObject({
      models: [
        { id: 'gemini-4-neon', name: 'Gemini 4 Neon' },
        { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
        { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
        { id: 'gpt-oss-120b-medium', name: 'GPT-OSS 120B (Medium)' },
      ],
      scope: 'all',
    });
  });

  it('answers the quota through the antigravity RPC, reads it again after a turn, and removes it on cleanup', async () => {
    const harness = createHarness();
    const cleanup = await setup(harness.context);

    const turn = await languageModelOf(harness)?.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      headers: { [SESSION_HEADER]: 'ses_usage' },
    });

    await collect(turn?.stream ?? new ReadableStream());

    await vi.waitFor(() => expect(harness.usageEvents).toHaveLength(1));

    expect(harness.usageEvents[0]).toMatchObject({
      name: 'updated',
      data: { groups: [{ name: 'Gemini Models' }, { name: 'Claude and GPT models' }] },
    });

    expect(await harness.callUsage({})).toEqual((harness.usageEvents[0] as { data: unknown }).data);

    await vi.waitFor(async () =>
      expect(await harness.callUsage({ sessionID: 'ses_usage' })).toMatchObject({
        session: { used: 125, size: 1000, total: 2456 },
      }),
    );

    expect(await harness.callUsage({ sessionID: 'ses_other' })).not.toHaveProperty('session');
    expect(await harness.callUsage({})).not.toHaveProperty('session');
    expect(harness.usageEvents).toHaveLength(1);

    await cleanup();

    expect(harness.usageDisposals()).toBe(1);
  });

  it('continues the parent’s agy conversation in a fork that copied all of it, and starts anew otherwise', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const harness = createHarness();

    cleanups.push(await setup(harness.context));

    async function answer(sessionID: string, text: string): Promise<string> {
      const turn = await languageModelOf(harness)?.doStream({
        prompt: [{ role: 'user', content: [{ type: 'text', text }] }],
        headers: { [SESSION_HEADER]: sessionID },
      });

      return textOf(turn ? await collect(turn.stream) : []);
    }

    await answer('ses_parent', 'hello');

    const parentAgyId = (harness.storage.get('sessions') as Record<string, string>)['ses_parent'];

    harness.setSessionMessages([
      { id: 'm1', type: 'user', text: 'hello' },
      { id: 'm2', type: 'assistant' },
    ]);

    harness.emitEvent({
      type: 'session.forked',
      data: { sessionID: 'ses_whole', parentID: 'ses_parent', boundary: { type: 'through', messageID: 'm2' } },
    });

    harness.emitEvent({
      type: 'session.forked',
      data: { sessionID: 'ses_part', parentID: 'ses_parent', boundary: { type: 'before', messageID: 'm2' } },
    });

    harness.emitEvent({
      type: 'session.forked',
      data: { sessionID: 'ses_orphan', parentID: 'ses_never_ran', boundary: { type: 'through', messageID: 'm2' } },
    });

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(await answer('ses_whole', 'show-fork')).toBe(`forked from: ${parentAgyId}`);
    expect(await answer('ses_part', 'show-fork')).toBe('forked from: none');
    expect(await answer('ses_orphan', 'show-fork')).toBe('forked from: none');

    // Later turns of the fork resume its own conversation.
    expect(await answer('ses_whole', 'show-fork')).toBe(`forked from: ${parentAgyId}`);

    harness.setSessionMessages(new Error('context failed'));

    harness.emitEvent({
      type: 'session.forked',
      data: { sessionID: 'ses_unread', parentID: 'ses_parent', boundary: { type: 'through', messageID: 'm2' } },
    });

    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not read the forked session'), expect.any(Error)),
    );

    // A fork deleted before its first turn leaves nothing behind.
    harness.setSessionMessages([{ id: 'm2', type: 'assistant' }]);

    harness.emitEvent({
      type: 'session.forked',
      data: { sessionID: 'ses_dropped', parentID: 'ses_parent', boundary: { type: 'through', messageID: 'm2' } },
    });

    harness.emitEvent({ type: 'session.deleted', data: { sessionID: 'ses_dropped' } });

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(await answer('ses_dropped', 'show-fork')).toBe('forked from: none');
  });

  it('saves a committed cut instead of the discarded resume ID even when the location closes before another turn', async () => {
    const harness = createHarness({ initialStorage: { sessions: { ses_kept: 'fake-session-previous' } } });
    const dispose = await setup(harness.context);

    const cut = { sessionId: 'fake-session-previous', messageId: 'step-1' };

    harness.setSessionMessages([{ id: 'a1', type: 'assistant', native: cut }]);
    harness.emitEvent({ type: 'session.revert.committed', data: { sessionID: 'ses_kept', to: 'u2' } });

    await Promise.resolve();
    await dispose();

    expect(harness.storage.get('sessions')).toEqual({ ses_kept: cut });
  });

  it.each([false, true])('uses the recorded step for forks and rewind (pre-turn configuration: %s)', async (configure) => {
    const harness = createHarness();

    cleanups.push(await setup(harness.context));

    async function partsOf(sessionID: string, text: string, id = 'gemini-4-neon', variant?: string): Promise<StreamPart[]> {
      const input = { model: { id } } as AISDKHooks['language'];

      harness.aisdkHooks.language?.(input);

      const turn = await input.language?.doStream({
        prompt: [{ role: 'user', content: [{ type: 'text', text }] }],
        headers: { [SESSION_HEADER]: sessionID, ...(variant ? { [VARIANT_HEADER]: variant } : {}) },
      });

      return turn ? await collect(turn.stream) : [];
    }

    const first = finishOf(await partsOf('ses_parent', 'hello', configure ? 'gemini-3.8-flash' : 'gemini-4-neon', 'high'));
    const second = finishOf(await partsOf('ses_parent', 'again', 'gemini-4-neon', configure ? 'low' : 'high'));
    const parentAgyId = (harness.storage.get('sessions') as Record<string, string>)['ses_parent'];
    const firstId = configure ? 'step-3' : 'step-1';
    const secondId = configure ? 'step-7' : 'step-3';

    // What OpenCode keeps as each assistant message's `native`.
    expect(first).toEqual({ antigravity: { sessionId: parentAgyId, messageId: firstId } });
    expect(second).toEqual({ antigravity: { sessionId: parentAgyId, messageId: secondId } });

    harness.setSessionMessages([
      { id: 'u1', type: 'user', text: 'hello' },
      { id: 'a1', type: 'assistant', native: { sessionId: parentAgyId, messageId: firstId } },
      { id: 'u2', type: 'user', text: 'again' },
      { id: 'a2a', type: 'assistant' },
      { id: 'a2', type: 'assistant', native: { sessionId: parentAgyId, messageId: secondId } },
    ]);

    harness.emitEvent({
      type: 'session.forked',
      data: { sessionID: 'ses_first', parentID: 'ses_parent', boundary: { type: 'before', messageID: 'u2' } },
    });

    harness.emitEvent({
      type: 'session.forked',
      data: { sessionID: 'ses_split', parentID: 'ses_parent', boundary: { type: 'through', messageID: 'a2a' } },
    });

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(textOf(await partsOf('ses_first', 'show-fork'))).toBe(`forked from: ${parentAgyId} at ${firstId}`);
    expect(textOf(await partsOf('ses_split', 'show-fork'))).toBe('forked from: none');

    harness.setSessionMessages([
      { id: 'u1', type: 'user', text: 'hello' },
      { id: 'a1', type: 'assistant', native: { sessionId: parentAgyId, messageId: firstId } },
      { id: 'replacement', type: 'user', text: 'show-fork' },
    ]);

    const committed = { type: 'session.revert.committed', data: { sessionID: 'ses_parent', to: 'u2' } } as const;

    harness.emitEvent(committed);
    expect(textOf(await partsOf('ses_parent', 'show-fork'))).toBe(`forked from: ${parentAgyId} at ${firstId}`);

    harness.setSessionMessages([]);
    harness.emitEvent(committed);
    expect(textOf(await partsOf('ses_parent', 'show-fork'))).toBe('forked from: none');

    harness.setSessionMessages(new Error('context unavailable'));
    harness.emitEvent(committed);
    expect(textOf(await partsOf('ses_parent', 'show-fork'))).toBe('forked from: none');

    harness.emitEvent({ ...committed, data: { sessionID: 'other', to: 'u1' } });
  });

  it('reads back the audio OpenCode refused from the stored message, and leaves the refusal when it cannot', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const refusal = 'ERROR: Cannot read "note.wav" (this model does not support audio input). Inform the user.';
    const harness = createHarness();

    cleanups.push(await setup(harness.context));

    async function answer(sessionID: string): Promise<string> {
      const turn = await languageModelOf(harness)?.doStream({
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

      return textOf(turn ? await collect(turn.stream) : []);
    }

    harness.setSessionMessages([
      {
        type: 'user',
        text: 'count the beeps',
        files: [{ data: 'AQID', mime: 'audio/wav', name: 'note.wav', source: { type: 'inline' } }],
      },
    ]);

    expect(await answer('ses_held')).toContain('count the beeps [audio]');

    harness.setSessionMessages(new Error('context failed'));

    expect(await answer('ses_unread')).toContain(refusal);

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('could not read the audio and video OpenCode kept from the model'),
      expect.any(Error),
    );
  });

  it('works without the RPC on an OpenCode that has none, logging why the quota is not offered', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const harness = createHarness({ noRpc: true });

    cleanups.push(await setup(harness.context));

    const turn = await languageModelOf(harness)?.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      headers: { [SESSION_HEADER]: 'ses_no_rpc' },
    });

    expect(textOf(turn ? await collect(turn.stream) : [])).toContain('hello');

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('could not register the antigravity usage RPC'),
      expect.any(TypeError),
    );
  });

  it('lists the models again when models changes to all after a catalog was saved under gemini', async () => {
    const harness = createHarness({
      options: { models: 'all' },
      initialStorage: {
        catalog: {
          models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', thoughtLevels: ['low', 'high'] }],
          scope: 'gemini',
        },
      },
    });

    cleanups.push(await setup(harness.context));

    expect(harness.reloads).toBe(1);

    expect(harness.storage.get('catalog')).toMatchObject({
      models: expect.arrayContaining([{ id: 'claude-opus-5-5', name: 'Claude Opus 5.5', thoughtLevels: ['low', 'high'] }]),
      scope: 'all',
    });
  });

  it('lists only registered skill IDs advertised to this session, without forwarding instructions', async () => {
    const harness = createHarness({
      skills: [
        { id: 'demo', description: 'Private description', content: 'Private content' },
        { id: 'denied', description: 'Other skill' },
        { id: 'manual', description: 'Manual', autoinvoke: false },
        { id: 'other', description: 'Another skill' },
      ],
    });

    cleanups.push(await setup(harness.context));

    const event = skillContext(['other', 'demo', 'manual', 'removed']);

    await harness.sessionHooks.context?.(event);

    const description = event.tools['skill']?.description ?? '';

    expect(description).toBe('Load a skill\n\nAvailable OpenCode skill IDs: demo, other');

    const turn = await languageModelOf(harness)?.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'show-tools' }] }],
      headers: { [SESSION_HEADER]: event.sessionID },
      tools: [{ ...SKILL_TOOL, description }],
    });

    expect(turn && textOf(await collect(turn.stream))).toBe(`tools: mcp_opencode_skill: ${description}`);

    await harness.sessionHooks.context?.(event);

    expect(event.tools['skill']?.description).toBe(description);
  });

  it('bounds the skill catalog by catalogLimit without splitting IDs or guessing what a session allows', async () => {
    const harness = createHarness({
      options: { catalogLimit: 'Available OpenCode skill IDs: demo'.length },
      skills: [{ id: 'other', description: 'Another skill' }, { id: 'demo', description: 'Demo' }, { id: 'a' }],
    });

    cleanups.push(await setup(harness.context));

    const event = skillContext(['other', 'demo', 'a']);

    await harness.sessionHooks.context?.(event);

    expect(event.tools['skill']?.description).toBe('Load a skill\n\nAvailable OpenCode skill IDs: demo');

    const stale = skillContext(['removed']);

    await harness.sessionHooks.context?.(stale);

    expect(stale.tools['skill']?.description).toBe(SKILL_TOOL.description);
  });

  it.each([{ tools: false }, { toolsPromptMode: 'off' }, { excludeTools: ['sk*'] }])(
    'skips discovery when skill guidance is disabled: %o',
    async (options) => {
      const harness = createHarness({ options, skills: [{ id: 'demo', description: 'Demo' }] });

      cleanups.push(await setup(harness.context));

      const event = skillContext(['demo']);
      const list = vi.spyOn(harness.context.skill, 'list');

      await harness.sessionHooks.context?.(event);

      expect(list).not.toHaveBeenCalled();
      expect(event.tools['skill']?.description).toBe(SKILL_TOOL.description);
    },
  );

  it('keeps the original skill description without guidance or when the registry fails', async () => {
    const harness = createHarness({ skills: new Error('registry offline') });

    cleanups.push(await setup(harness.context));

    const event = skillContext(['demo']);
    const list = vi.spyOn(harness.context.skill, 'list');

    await harness.sessionHooks.context?.(event);
    event.system = [
      { type: 'text', text: '<available_skills><id>demo</id></available_skills>' },
      { type: 'text', text: '', metadata: { experimental: { instructions: [{ key: 'core/skill-guidance' }] } } },
    ];
    await harness.sessionHooks.context?.(event);

    expect(list).toHaveBeenCalledTimes(1);
    expect(event.tools['skill']?.description).toBe(SKILL_TOOL.description);
  });

  it('does not reuse initial skill permissions after a system update on resume', async () => {
    const harness = createHarness({ skills: [{ id: 'revoked', description: 'Previously allowed' }] });

    cleanups.push(await setup(harness.context));

    const event = skillContext(['revoked']);
    const list = vi.spyOn(harness.context.skill, 'list');

    event.messages.push({
      role: 'system',
      content: [{ type: 'text', text: 'The following skill IDs are no longer available and must not be used: revoked.' }],
    });
    await harness.sessionHooks.context?.(event);

    expect(event.messages).toEqual([]);
    expect(event.tools['skill']?.description).toBe(SKILL_TOOL.description);
    expect(list).not.toHaveBeenCalled();
  });

  it('ignores ambiguous guidance when a skill description embeds another skill entry', async () => {
    const description = 'First line\n  <skill>\n    <id>denied</id>\n  </skill>';

    const harness = createHarness({
      skills: [
        { id: 'demo', name: 'demo', description },
        { id: 'denied', name: 'denied', description: 'Private' },
      ],
    });

    cleanups.push(await setup(harness.context));

    const event = skillContext(['demo'], description);

    await harness.sessionHooks.context?.(event);

    expect(event.tools['skill']?.description).toBe(SKILL_TOOL.description);
  });

  it('reads OpenCode’s tool registry for the Code Mode catalog in execute’s description, bounded by catalogLimit', async () => {
    for (const [catalogLimit, expected] of [
      [undefined, `${TOOLS_PROMPT.codemode}\n- example_ns_lookup — Look a thing up.`],
      [10, `${TOOLS_PROMPT.codemode}\n- …and 1 more groups`],
    ] as const) {
      const harness = createHarness({
        ...(catalogLimit === undefined ? {} : { options: { catalogLimit } }),
        registered: [
          {
            id: 'example_ns_lookup',
            name: 'lookup',
            description: 'Look a thing up. More.',
            options: {
              namespace: 'example_ns',
              codemode: true,
            },
          },
        ],
      });

      cleanups.push(await setup(harness.context));

      const turn = await languageModelOf(harness)?.doStream({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'show-tools' }] }],
        headers: { [SESSION_HEADER]: `ses_registry_${catalogLimit ?? 'default'}` },
        tools: [SKILL_TOOL, { type: 'function', name: 'execute', description: 'Run code.', inputSchema: { type: 'object' } }],
      });

      expect(textOf(turn ? await collect(turn.stream) : [])).toContain(`mcp_opencode_execute: Run code.\n\n${expected}`);
    }
  });

  it('leaves the tools excludeTools matches out of the bridge and of the Code Mode catalog', async () => {
    const harness = createHarness({
      options: { excludeTools: ['review_*', 'example_ns'] },
      registered: [
        {
          id: 'example_ns_lookup',
          name: 'lookup',
          description: 'Look a thing up. More.',
          options: {
            namespace: 'example_ns',
            codemode: true,
          },
        },
      ],
    });

    cleanups.push(await setup(harness.context));

    const turn = await languageModelOf(harness)?.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'show-tools' }] }],
      headers: { [SESSION_HEADER]: 'ses_excluded' },
      tools: [
        SKILL_TOOL,
        { type: 'function', name: 'review_submit', description: 'Submit a review.', inputSchema: { type: 'object' } },
        { type: 'function', name: 'execute', description: 'Run code.', inputSchema: { type: 'object' } },
      ],
    });
    const text = textOf(turn ? await collect(turn.stream) : []);

    expect(text).toBe('tools: mcp_opencode_execute: Run code. || mcp_opencode_skill: Load a skill');
    expect(text).not.toContain('review_submit');
    expect(text).not.toContain('example_ns');
  });

  it('runs turns with the tools bridge off', async () => {
    const harness = createHarness({ options: { tools: false } });

    cleanups.push(await setup(harness.context));

    const turn = await languageModelOf(harness)?.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'plain' }] }],
      headers: { [SESSION_HEADER]: 'ses_plain' },
      tools: [{ type: 'function', name: 'skill', inputSchema: { type: 'object' } }],
    });

    expect(textOf(turn ? await collect(turn.stream) : [])).toContain('echo: plain');
  });

  it('uses a saved catalog without starting agy, resumes saved sessions for manual compaction, and logs errors', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const harness = createHarness({
      initialStorage: {
        catalog: {
          models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', contextWindow: 1_048_576, thoughtLevels: ['low', 'high'] }],
        },
        sessions: { ses_saved: 'fake-session-99999-1' },
      },
      failStorageSet: true,
      failReload: true,
    });

    const cleanup = await setup(harness.context);

    cleanups.push(cleanup);

    // Saved catalog skips discovery on startup.
    expect(harness.reloads).toBe(0);

    // Manual compaction on a session not yet in runtime resumes it via savedSessionId.
    harness.emitEvent({ type: 'session.compaction.started', data: { sessionID: 'ses_saved', reason: 'manual' } });

    const resumedCompact = { sessionID: 'ses_saved' } as SessionHooks['compaction'];

    await harness.sessionHooks.compaction?.(resumedCompact);
    expect(resumedCompact.result?.summary).toContain('Conversation compacted.');

    // Triggering a session mapping save error and catalog reload error logs without throwing.
    const langInput = { model: { id: 'gemini-4-neon' } } as AISDKHooks['language'];

    harness.aisdkHooks.language?.(langInput);

    const turn = await langInput.language?.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      headers: { [SESSION_HEADER]: 'ses_new' },
    });

    if (turn) {
      await collect(turn.stream);
    }

    // Failing the event stream while not aborted logs the error.
    harness.failEvents(new Error('stream dropped'));

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('stopped following session events'), expect.any(Error));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not save the agy session mapping'), expect.any(Error));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not register the models agy offers'), expect.any(Error));
  });

  it('cleans up when registration fails, and logs when first discovery fails or returns empty compaction text', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // Registration failure cleans up and rethrows.
    const failingReg = createHarness({ failTransform: true });

    await expect(setup(failingReg.context)).rejects.toThrow('transform failed');

    // First discovery failure (bad command + failing storage.get) logs without failing setup.
    const failingDiscovery = createHarness({
      options: { command: '/nonexistent/agy', args: [] },
      failStorageGet: true,
    });

    const cleanupBad = await setup(failingDiscovery.context);

    cleanups.push(cleanupBad);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not read the models agy offers'), expect.any(Error));

    const quiet = createHarness({
      options: { command: QUIET_AGY_BIN, args: [], idleTimeout: '50ms' },
      initialStorage: { sessions: { ses_quiet: 'quiet-1' } },
    });

    const cleanupQuiet = await setup(quiet.context);

    cleanups.push(cleanupQuiet);

    // Run a turn while catalog has no models so learnContextWindow returns undefined.
    const langInput = { model: { id: 'gemini-4-neon' } } as AISDKHooks['language'];

    quiet.aisdkHooks.language?.(langInput);

    const turn = await langInput.language?.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      headers: { [SESSION_HEADER]: 'ses_quiet' },
    });

    if (turn) {
      await collect(turn.stream);
    }

    // Manual compaction with empty text uses AGY_COMPACTION_SUMMARY directly.
    quiet.emitEvent({ type: 'session.compaction.started', data: { sessionID: 'ses_quiet', reason: 'manual' } });

    const quietCompact = { sessionID: 'ses_quiet' } as SessionHooks['compaction'];

    await quiet.sessionHooks.compaction?.(quietCompact);
    expect(quietCompact.result?.summary).toBe('Antigravity compacted this conversation in its own session.');

    // Let idleTimeout fire so `log` is also exercised without a `detail` argument.
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(warn).toHaveBeenCalledWith('[antigravity] agy acp idle; closing process', '');
  });

  it('syncs session titles from agy without overwriting manual renames', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const harness = createHarness();
    const cleanup = await setup(harness.context);

    cleanups.push(cleanup);

    const langInput = { model: { id: 'gemini-4-neon' } } as AISDKHooks['language'];

    harness.aisdkHooks.language?.(langInput);

    const model = langInput.language;

    // 1. Provisional title set first, then agy generates a title read via session/list on turn end.
    harness.setSessionMessages([{ type: 'user', text: 'first prompt' }]);

    const provisional = { sessionID: 'ses_sync' } as SessionHooks['title'];

    await harness.sessionHooks.title?.(provisional);
    harness.setSessionTitle(provisional.result);

    const turn1 = await model?.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'first prompt' }] }],
      headers: { [SESSION_HEADER]: 'ses_sync' },
    });

    if (turn1) {
      await collect(turn1.stream);
    }

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(harness.updatedTitles).toEqual([{ sessionID: 'ses_sync', title: 'Agy: first prompt' }]);

    // A later push-title or title hook on an already-synced session does nothing extra.
    const turn1b = await model?.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'push-title second' }] }],
      headers: { [SESSION_HEADER]: 'ses_sync' },
    });

    if (turn1b) {
      await collect(turn1b.stream);
    }

    const repeatTitle = { sessionID: 'ses_sync' } as SessionHooks['title'];

    await harness.sessionHooks.title?.(repeatTitle);
    expect(harness.updatedTitles).toHaveLength(1);

    // A turn where agy has not set a title yet leaves the provisional title alone.
    harness.setSessionMessages([{ type: 'user', text: 'blank title turn' }]);

    const blankProvisional = { sessionID: 'ses_blank' } as SessionHooks['title'];

    await harness.sessionHooks.title?.(blankProvisional);
    harness.setSessionTitle(blankProvisional.result);

    const turnBlank = await model?.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'blank-title' }] }],
      headers: { [SESSION_HEADER]: 'ses_blank' },
    });

    if (turnBlank) {
      await collect(turnBlank.stream);
    }

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(harness.updatedTitles).toHaveLength(1);

    // 2. Push title arrives before title hook: title hook returns agy's title directly.
    const turn2 = await model?.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'push-title early' }] }],
      headers: { [SESSION_HEADER]: 'ses_push' },
    });

    if (turn2) {
      await collect(turn2.stream);
    }

    const fromAgy = { sessionID: 'ses_push' } as SessionHooks['title'];

    await harness.sessionHooks.title?.(fromAgy);
    expect(fromAgy.result).toBe('Agy: push-title early');

    // 3. Manual rename is never overwritten by agy's title.
    harness.setSessionMessages([{ type: 'user', text: 'rename test' }]);

    const renamed = { sessionID: 'ses_manual' } as SessionHooks['title'];

    await harness.sessionHooks.title?.(renamed);
    harness.setSessionTitle('My custom title');

    const turn3 = await model?.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'push-title rename' }] }],
      headers: { [SESSION_HEADER]: 'ses_manual' },
    });

    if (turn3) {
      await collect(turn3.stream);
    }

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(harness.updatedTitles).toHaveLength(1);

    // 4. Failed session.update logs without throwing.
    harness.setFailSessionUpdate(true);
    harness.setSessionMessages([{ type: 'user', text: 'fail update' }]);

    const failProvisional = { sessionID: 'ses_fail_update' } as SessionHooks['title'];

    await harness.sessionHooks.title?.(failProvisional);
    harness.setSessionTitle(failProvisional.result);

    const turn4 = await model?.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'fail update' }] }],
      headers: { [SESSION_HEADER]: 'ses_fail_update' },
    });

    if (turn4) {
      await collect(turn4.stream);
    }

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('could not update the session title from agy'),
      expect.any(Error),
    );

    // 5. Failed session/list read (quiet agy has no session/list handler) logs without throwing.
    const quiet = createHarness({ options: { command: QUIET_AGY_BIN, args: [], idleTimeout: 0 } });
    const cleanupQuiet = await setup(quiet.context);

    cleanups.push(cleanupQuiet);

    const quietLang = { model: { id: 'gemini-4-neon' } } as AISDKHooks['language'];

    quiet.aisdkHooks.language?.(quietLang);
    quiet.setSessionMessages([{ type: 'user', text: 'no list' }]);

    const quietTitle = { sessionID: 'ses_no_list' } as SessionHooks['title'];

    await quiet.sessionHooks.title?.(quietTitle);
    quiet.setSessionTitle(quietTitle.result);

    const quietTurn = await quietLang.language?.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'no list' }] }],
      headers: { [SESSION_HEADER]: 'ses_no_list' },
    });

    if (quietTurn) {
      await collect(quietTurn.stream);
    }

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not read the session title from agy'), expect.any(Error));
  });

  it('excludes experimental.step messages by stored ID while keeping user input, skills and delivered quotes', async () => {
    const harness = createHarness();

    cleanups.push(await setup(harness.context));

    const event = skillContext([]);

    const { sessionID } = event;

    const user = { id: 'msg_user', role: 'user', content: [{ type: 'text', text: 'same text' }] } as const;

    const skill = { ...user, id: 'msg_skill' };

    const quote = { ...user, id: 'msg_quote' };

    const step = { ...user, id: 'msg_step' };

    const tagged = { ...user, id: 'msg_tagged', metadata: { source: 'another plugin' } };

    harness.setSessionMessages([
      { type: 'synthetic', id: step.id },
      { type: 'synthetic', id: tagged.id },
      { type: 'synthetic', id: quote.id },
      { type: 'user', id: user.id },
      { type: 'skill', id: skill.id },
    ]);

    harness.emitEvent({ type: 'session.inbox.delivered', data: { sessionID, inboxID: quote.id } });
    harness.emitEvent({
      type: 'session.step.started',
      data: { sessionID, model: { id: 'gemini-4-neon', providerID: 'antigravity' } },
    });

    await new Promise<void>((resolve) => setImmediate(resolve));

    event.messages = [step, tagged, quote, user, skill];
    await harness.sessionHooks.context?.(event);

    expect(event.messages).toEqual([quote, user, skill]);

    event.messages = [{ role: 'assistant', content: [] }, step];
    await harness.sessionHooks.context?.(event);

    expect(event.messages).toEqual([{ role: 'assistant', content: [] }]);

    harness.setSessionMessages(new Error('history unavailable'));
    event.messages = [quote];
    await harness.sessionHooks.context?.(event);

    expect(event.messages).toEqual([quote]);

    harness.emitEvent({ type: 'session.execution.interrupted', data: { sessionID, reason: 'user' } });
    await new Promise<void>((resolve) => setImmediate(resolve));

    await expect(harness.sessionHooks.context?.(event)).rejects.toThrow('history unavailable');
  });

  it('drops OpenCode system and instruction notices in the context hook before doStream', async () => {
    const harness = createHarness();

    cleanups.push(await setup(harness.context));

    const user = { role: 'user', content: [{ type: 'text', text: 'hello' }] };
    const assistant = { role: 'assistant', content: [] };
    const tool = { role: 'tool', content: [] };
    const systemNotice = { role: 'system', content: [{ type: 'text', text: 'The instructions changed:\n...' }] };

    const instructionNotice = {
      role: 'user',
      metadata: { instruction: { paths: ['/repo/sub/AGENTS.md'] } },
      content: [{ type: 'text', text: 'Instructions from: /repo/sub/AGENTS.md' }],
    };

    const event = {
      sessionID: 'ses_context',
      tools: {},
      messages: [user, assistant, tool, systemNotice, instructionNotice],
    } as unknown as SessionHooks['context'];

    await harness.sessionHooks.context?.(event);

    expect(event.messages).toEqual([user, assistant, tool]);
  });
});
