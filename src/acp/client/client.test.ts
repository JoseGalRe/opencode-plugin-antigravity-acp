import { agent, ndJsonStream, PROTOCOL_VERSION, RequestError } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vite-plus/test';

import { agyErrorKind, connectAgyClient } from './client.ts';
import { CLIENT_INFO } from './client.types.ts';

import type { AgyClientHandlers } from './client.types.ts';
import type {
  CreateElicitationResponse,
  InitializeRequest,
  RequestPermissionResponse,
  SessionNotification,
  Stream,
} from '@agentclientprotocol/sdk';

/**
 * Two ndjson streams joined back to back, as `agy acp`'s stdio would be.
 */
function streamPair(): { clientSide: Stream; agentSide: Stream } {
  const toAgent = new TransformStream<Uint8Array, Uint8Array>();
  const toClient = new TransformStream<Uint8Array, Uint8Array>();

  return {
    clientSide: ndJsonStream(toAgent.writable, toClient.readable),
    agentSide: ndJsonStream(toClient.writable, toAgent.readable),
  };
}

function voidFn(): void {
  // no-op
}

function deferred<T>() {
  let resolve: (value: T) => void = voidFn;

  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

const PERMISSION_OPTIONS = [
  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
  { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
] as const;

function handlers(overrides: Partial<AgyClientHandlers> = {}): AgyClientHandlers {
  return {
    onSessionUpdate: () => {},
    requestPermission: () => Promise.resolve({ outcome: { outcome: 'selected', optionId: 'deny' } }),
    ...overrides,
  };
}

function textChunk(sessionId: string, text: string): SessionNotification {
  return { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } };
}

describe('agyErrorKind', () => {
  it('names agy’s known errors by code and message, and no other', () => {
    expect(agyErrorKind(new RequestError(-32_002, 'Session not found: abc'))).toBe('sessionNotFound');
    expect(agyErrorKind({ code: -32_002, message: 'Session not found: abc' })).toBe('sessionNotFound');

    expect(agyErrorKind(new RequestError(-32_002, 'Resource not found: file.txt'))).toBeUndefined();
    expect(agyErrorKind(new RequestError(-32_602, 'Session not found: abc'))).toBeUndefined();
    expect(agyErrorKind(new RequestError(-32_603, 'Failed to read session abc'))).toBeUndefined();
    expect(agyErrorKind({ code: -32_002 })).toBeUndefined();
    expect(agyErrorKind(new Error('Session not found: abc'))).toBeUndefined();
    expect(agyErrorKind('Session not found: abc')).toBeUndefined();
    expect(agyErrorKind(null)).toBeUndefined();
  });
});

describe('connectAgyClient', () => {
  it('introduces itself honestly and advertises only the capabilities it serves', async () => {
    const { clientSide, agentSide } = streamPair();

    const received: InitializeRequest[] = [];

    agent()
      .onRequest('initialize', ({ params }) => {
        received.push(params);
        return { protocolVersion: PROTOCOL_VERSION, agentInfo: { name: 'Fake ACP Server', version: '1.0.0' }, authMethods: [] };
      })
      .connect(agentSide);

    const acp = await connectAgyClient(clientSide, handlers());

    // The SDK's schema fills in defaults such as `auth`; only what the client sent is checked.
    expect(received).toHaveLength(1);

    expect(received[0]).toMatchObject({
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: CLIENT_INFO,
    });

    expect(CLIENT_INFO.name).toBe('@josegalre/opencode-plugin-antigravity-acp');
    expect(acp.agent.agentInfo?.name).toBe('Fake ACP Server');

    acp.close();
  });

  it('advertises file access and routes it to the file-system handlers', async () => {
    const { clientSide, agentSide } = streamPair();

    const written: string[] = [];

    let capabilities: InitializeRequest['clientCapabilities'];

    agent()
      .onRequest('initialize', ({ params }) => {
        capabilities = params.clientCapabilities;
        return { protocolVersion: PROTOCOL_VERSION };
      })
      .onRequest('session/new', () => ({ sessionId: 's1' }))
      .onRequest('session/prompt', async ({ params, client }) => {
        const { content } = await client.request('fs/read_text_file', { sessionId: params.sessionId, path: '/repo/a.txt' });

        await client.request('fs/write_text_file', {
          sessionId: params.sessionId,
          path: '/repo/b.txt',
          content: `${content}!`,
        });

        return { stopReason: 'end_turn' };
      })
      .connect(agentSide);

    const acp = await connectAgyClient(
      clientSide,
      handlers({
        fileSystem: {
          readTextFile: (request) => Promise.resolve({ content: `contents of ${request.path}` }),
          writeTextFile: (request) => {
            written.push(`${request.path}=${request.content}`);
            return Promise.resolve();
          },
        },
      }),
    );

    const { sessionId } = await acp.newSession({ cwd: '/repo', mcpServers: [] });

    await expect(acp.prompt({ sessionId, prompt: [{ type: 'text', text: 'copy' }] })).resolves.toEqual({
      stopReason: 'end_turn',
    });

    expect(capabilities?.fs).toEqual({ readTextFile: true, writeTextFile: true });
    expect(written).toEqual(['/repo/b.txt=contents of /repo/a.txt!']);

    acp.close();
  });

  it('delivers a turn’s updates in order before the turn settles', async () => {
    const { clientSide, agentSide } = streamPair();

    const seen: string[] = [];

    agent()
      .onRequest('initialize', () => ({ protocolVersion: PROTOCOL_VERSION }))
      .onRequest('session/new', () => ({ sessionId: 's1' }))
      .onRequest('session/prompt', async ({ params, client }) => {
        for (const text of ['Hel', 'lo', ' world']) {
          await client.notify('session/update', textChunk(params.sessionId, text));
        }

        return { stopReason: 'end_turn' };
      })
      .connect(agentSide);

    const acp = await connectAgyClient(
      clientSide,
      handlers({
        onSessionUpdate: ({ update }) => {
          if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
            seen.push(update.content.text);
          }
        },
      }),
    );

    const { sessionId } = await acp.newSession({ cwd: '/repo', mcpServers: [] });
    const response = await acp.prompt({ sessionId, prompt: [{ type: 'text', text: 'hi' }] });

    expect(seen).toEqual(['Hel', 'lo', ' world']);
    expect(response.stopReason).toBe('end_turn');

    acp.close();
  });

  it('passes the decision on a permission request back to the agent', async () => {
    const { clientSide, agentSide } = streamPair();

    const outcomes: RequestPermissionResponse[] = [];

    agent()
      .onRequest('initialize', () => ({ protocolVersion: PROTOCOL_VERSION }))
      .onRequest('session/new', () => ({ sessionId: 's1' }))
      .onRequest('session/prompt', async ({ params, client }) => {
        outcomes.push(
          await client.request('session/request_permission', {
            sessionId: params.sessionId,
            toolCall: { toolCallId: 't1', title: 'rm -rf build' },
            options: [...PERMISSION_OPTIONS],
          }),
        );
        return { stopReason: 'end_turn' };
      })
      .connect(agentSide);

    const acp = await connectAgyClient(
      clientSide,
      handlers({
        requestPermission: (request) =>
          Promise.resolve({
            outcome: { outcome: 'selected', optionId: request.toolCall.title === 'rm -rf build' ? 'allow' : 'deny' },
          }),
      }),
    );

    const { sessionId } = await acp.newSession({ cwd: '/repo', mcpServers: [] });

    await acp.prompt({ sessionId, prompt: [{ type: 'text', text: 'clean' }] });
    expect(outcomes).toEqual([{ outcome: { outcome: 'selected', optionId: 'allow' } }]);

    acp.close();
  });

  it('cancels a turn: sends session/cancel and answers its pending permission request with cancelled', async () => {
    const { clientSide, agentSide } = streamPair();

    const cancelled = deferred<string>();
    const permissionAsked = deferred<undefined>();
    const outcomes: RequestPermissionResponse[] = [];

    agent()
      .onRequest('initialize', () => ({ protocolVersion: PROTOCOL_VERSION }))
      .onRequest('session/new', () => ({ sessionId: 's1' }))
      .onNotification('session/cancel', ({ params }) => {
        cancelled.resolve(params.sessionId);
      })
      .onRequest('session/prompt', async ({ params, client }) => {
        outcomes.push(
          await client.request('session/request_permission', {
            sessionId: params.sessionId,
            toolCall: { toolCallId: 't1', title: 'deploy' },
            options: [...PERMISSION_OPTIONS],
          }),
        );
        await cancelled.promise;
        return { stopReason: 'cancelled' };
      })
      .connect(agentSide);

    const acp = await connectAgyClient(
      clientSide,
      handlers({
        // Never decides on its own: only the cancellation can answer.
        requestPermission: () => {
          permissionAsked.resolve(undefined);
          return new Promise(() => {});
        },
      }),
    );

    const { sessionId } = await acp.newSession({ cwd: '/repo', mcpServers: [] });

    const turn = new AbortController();
    const response = acp.prompt({ sessionId, prompt: [{ type: 'text', text: 'deploy' }] }, turn.signal);

    await permissionAsked.promise;
    turn.abort();

    await expect(response).resolves.toEqual({ stopReason: 'cancelled' });
    await expect(cancelled.promise).resolves.toBe('s1');

    expect(outcomes).toEqual([{ outcome: { outcome: 'cancelled' } }]);

    acp.close();
  });

  it('advertises form elicitation and answers forms, of a session or of a request, through the elicit handler', async () => {
    const { clientSide, agentSide } = streamPair();

    const outcomes: CreateElicitationResponse[] = [];

    let capabilities: InitializeRequest['clientCapabilities'];

    agent()
      .onRequest('initialize', ({ params }) => {
        capabilities = params.clientCapabilities;
        return { protocolVersion: PROTOCOL_VERSION };
      })
      .onRequest('session/new', () => ({ sessionId: 's1' }))
      .onRequest('session/prompt', async ({ params, client }) => {
        const requestedSchema = { type: 'object', properties: {} } as const;

        outcomes.push(
          await client.request('elicitation/create', {
            sessionId: params.sessionId,
            toolCallId: 't1',
            mode: 'form',
            message: 'Pick a letter',
            requestedSchema,
          }),
          await client.request('elicitation/create', { requestId: 7, mode: 'form', message: 'Your name', requestedSchema }),
        );

        return { stopReason: 'end_turn' };
      })
      .connect(agentSide);

    const acp = await connectAgyClient(
      clientSide,
      handlers({ elicit: (request) => Promise.resolve({ action: 'accept', content: { asked: request.message } }) }),
    );

    const { sessionId } = await acp.newSession({ cwd: '/repo', mcpServers: [] });

    await acp.prompt({ sessionId, prompt: [{ type: 'text', text: 'ask' }] });

    expect(capabilities?.elicitation).toEqual({ form: {} });

    expect(outcomes).toEqual([
      { action: 'accept', content: { asked: 'Pick a letter' } },
      { action: 'accept', content: { asked: 'Your name' } },
    ]);

    acp.close();
  });

  it('answers cancel for a form of a cancelled turn, pending or asked after the cancellation', async () => {
    const { clientSide, agentSide } = streamPair();

    const cancelled = deferred<string>();
    const asked = deferred<undefined>();
    const outcomes: CreateElicitationResponse[] = [];

    agent()
      .onRequest('initialize', () => ({ protocolVersion: PROTOCOL_VERSION }))
      .onRequest('session/new', () => ({ sessionId: 's1' }))
      .onNotification('session/cancel', ({ params }) => {
        cancelled.resolve(params.sessionId);
      })
      .onRequest('session/prompt', async ({ params, client }) => {
        const form = {
          sessionId: params.sessionId,
          mode: 'form',
          message: 'Pick a letter',
          requestedSchema: { type: 'object', properties: {} },
        } as const;

        outcomes.push(await client.request('elicitation/create', form));
        await cancelled.promise;
        outcomes.push(await client.request('elicitation/create', form));

        return { stopReason: 'cancelled' };
      })
      .connect(agentSide);

    const acp = await connectAgyClient(
      clientSide,
      handlers({
        // Never answers on its own: only the cancellation can.
        elicit: () => {
          asked.resolve(undefined);
          return new Promise(() => {});
        },
      }),
    );

    const { sessionId } = await acp.newSession({ cwd: '/repo', mcpServers: [] });

    const turn = new AbortController();
    const response = acp.prompt({ sessionId, prompt: [{ type: 'text', text: 'ask' }] }, turn.signal);

    await asked.promise;
    turn.abort();

    await expect(response).resolves.toEqual({ stopReason: 'cancelled' });

    expect(outcomes).toEqual([{ action: 'cancel' }, { action: 'cancel' }]);

    acp.close();
  });

  it('refuses a server that answers another protocol version, and closes the connection', async () => {
    const { clientSide, agentSide } = streamPair();

    agent()
      .onRequest('initialize', () => ({ protocolVersion: PROTOCOL_VERSION + 1 }))
      .connect(agentSide);

    await expect(connectAgyClient(clientSide, handlers())).rejects.toThrow(
      `agy acp answered ACP protocol version ${PROTOCOL_VERSION + 1}`,
    );
  });

  it('closes the connection and rethrows when initialize fails', async () => {
    const { clientSide, agentSide } = streamPair();

    agent()
      .onRequest('initialize', () => {
        throw new Error('init failed');
      })
      .connect(agentSide);

    await expect(connectAgyClient(clientSide, handlers())).rejects.toThrow('Internal error');
  });

  it('supports loadSession, pre-aborted prompts, permission requests outside turns, and concurrent prompts', async () => {
    const { clientSide, agentSide } = streamPair();
    const firstPrompt = deferred<undefined>();
    const secondDone = deferred<undefined>();
    const outcomes: RequestPermissionResponse[] = [];

    let promptCount = 0;

    agent()
      .onRequest('initialize', () => ({ protocolVersion: PROTOCOL_VERSION }))
      .onRequest('session/new', () => ({ sessionId: 's1' }))
      .onRequest('session/load', () => ({}))
      .onNotification('session/cancel', () => {})
      .onRequest('session/prompt', async ({ params, client }) => {
        promptCount += 1;

        if (promptCount === 1) {
          // Pre-aborted prompt: turn signal is already aborted before request_permission arrives.
          outcomes.push(
            await client.request('session/request_permission', {
              sessionId: params.sessionId,
              toolCall: { toolCallId: 't0', title: 'pre-aborted' },
              options: [...PERMISSION_OPTIONS],
            }),
          );

          // Permission request for a session without an active turn falls back to the request signal.
          outcomes.push(
            await client.request('session/request_permission', {
              sessionId: 'other-session',
              toolCall: { toolCallId: 't-other', title: 'outside-turn' },
              options: [...PERMISSION_OPTIONS],
            }),
          );

          return { stopReason: 'cancelled' };
        }

        if (promptCount === 2) {
          await firstPrompt.promise;

          return { stopReason: 'end_turn' };
        }

        secondDone.resolve(undefined);

        return { stopReason: 'end_turn' };
      })
      .connect(agentSide);

    const acp = await connectAgyClient(clientSide, handlers());

    const { sessionId } = await acp.newSession({ cwd: '/repo', mcpServers: [] });

    await expect(acp.loadSession({ sessionId, cwd: '/repo', mcpServers: [] })).resolves.toEqual({});

    const aborted = new AbortController();

    aborted.abort();

    await expect(acp.prompt({ sessionId, prompt: [{ type: 'text', text: 'skip' }] }, aborted.signal)).resolves.toEqual({
      stopReason: 'cancelled',
    });

    expect(outcomes).toEqual([{ outcome: { outcome: 'cancelled' } }, { outcome: { outcome: 'selected', optionId: 'deny' } }]);

    // Overlapping prompts on the same session: the second replaces the first's turn signal before the first finishes.
    const overlapping = acp.prompt({ sessionId, prompt: [{ type: 'text', text: 'first' }] });
    const second = acp.prompt({ sessionId, prompt: [{ type: 'text', text: 'second' }] });

    await secondDone.promise;
    firstPrompt.resolve(undefined);

    await expect(Promise.all([overlapping, second])).resolves.toEqual([{ stopReason: 'end_turn' }, { stopReason: 'end_turn' }]);

    // Cancelling after the connection closes swallows the failed session/cancel notification.
    const lateAbort = new AbortController();
    const pending = acp.prompt({ sessionId, prompt: [{ type: 'text', text: 'late' }] }, lateAbort.signal);

    acp.close();
    lateAbort.abort();

    await expect(pending).rejects.toThrow('ACP connection closed');
  });
});
