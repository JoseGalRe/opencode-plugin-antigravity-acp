import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

import { createTurnRunner } from './turn-runner.ts';

import type { CallToolResult } from '../../mcp/bridge/bridge.types.ts';
import type { StreamPart } from '../ai-sdk/ai-sdk.types.ts';
import type { BridgedCall, RunTurn, TurnRunner, TurnRunnerOptions } from './turn-runner.types.ts';
import type { PromptResponse, SessionUpdate } from '@agentclientprotocol/sdk';

type FakeTurn = {
  run: RunTurn;
  update: (update: SessionUpdate) => void;
  finish: (response: PromptResponse) => void;
  fail: (error: Error) => void;
  signal: () => AbortSignal | undefined;
};

type FakeCall = {
  call: BridgedCall;
  answers: CallToolResult[];
  cancel: () => void;
};

const runners: TurnRunner[] = [];

afterEach(() => {
  for (const runner of runners.splice(0)) {
    runner.dispose();
  }

  vi.useRealTimers();
});

function runner(options: TurnRunnerOptions = {}): TurnRunner {
  const created = createTurnRunner({ settle: 5, ...options });

  runners.push(created);

  return created;
}

function fakeTurn(): FakeTurn {
  const { promise, resolve, reject } = Promise.withResolvers<PromptResponse>();

  let push: ((update: SessionUpdate) => void) | undefined;
  let signal: AbortSignal | undefined;

  return {
    run: (onUpdate, turnSignal) => {
      push = onUpdate;
      signal = turnSignal;
      turnSignal.addEventListener('abort', () => resolve({ stopReason: 'cancelled' }), { once: true });

      return promise;
    },
    update: (update) => push?.(update),
    finish: resolve,
    fail: reject,
    signal: () => signal,
  };
}

function fakeCall(name: string, args: Record<string, unknown> = {}): FakeCall {
  const answers: CallToolResult[] = [];
  const controller = new AbortController();

  return {
    call: { name, arguments: args, respond: (result) => answers.push(result), signal: controller.signal },
    answers,
    cancel: () => controller.abort(),
  };
}

function text(value: string): SessionUpdate {
  return { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } };
}

async function readAll(stream: ReadableStream<StreamPart>): Promise<StreamPart[]> {
  const parts: StreamPart[] = [];

  for await (const part of stream) {
    parts.push(part);
  }

  return parts;
}

function toolCallId(parts: readonly StreamPart[]): string {
  const call = parts.find((part) => part.type === 'tool-call');

  return call?.type === 'tool-call' ? call.toolCallId : '';
}

/**
 * A turn agy never ends.
 */
function stuck(): Promise<PromptResponse> {
  return new Promise<PromptResponse>(() => {});
}

const RESULT: CallToolResult = {
  content: [
    {
      type: 'text',
      text: 'skill loaded',
    },
  ],
};

describe('createTurnRunner', () => {
  it('streams a turn without bridged calls into one model call', async () => {
    const turns = runner();
    const turn = fakeTurn();
    const stream = await turns.start('ses_1', turn.run);

    turn.update(text('Hi'));
    turn.finish({ stopReason: 'end_turn' });

    expect((await readAll(stream)).map((part) => part.type)).toEqual([
      'stream-start',
      'text-start',
      'text-delta',
      'text-end',
      'finish',
    ]);

    const late = fakeCall('skill');

    turns.call('ses_1', late.call);

    expect(late.answers).toMatchObject([{ isError: true }]);
  });

  it('parks on a bridged call and resumes the same ACP turn with its result', async () => {
    const turns = runner();
    const turn = fakeTurn();
    const first = await turns.start('ses_1', turn.run);
    const skill = fakeCall('skill', { name: 'tdd' });

    turn.update(text('Loading'));
    turns.call('ses_1', skill.call);

    const parked = await readAll(first);
    const id = toolCallId(parked);

    expect(parked).toEqual([
      { type: 'stream-start', warnings: [] },
      { type: 'text-start', id: 'text-1' },
      { type: 'text-delta', id: 'text-1', delta: 'Loading' },
      { type: 'text-end', id: 'text-1' },
      { type: 'tool-call', toolCallId: id, toolName: 'skill', input: '{"name":"tdd"}' },
      expect.objectContaining({ type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' } }),
    ]);
    expect(turn.signal()?.aborted).toBe(false);

    // Updates while parked wait for the next model call.
    turn.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Waiting' } });

    const second = turns.resume('ses_1', [{ toolCallId: id, result: RESULT }]);

    expect(skill.answers).toEqual([RESULT]);

    turn.update(text('Done'));
    turn.finish({ stopReason: 'end_turn' });

    expect((await readAll(second)).map((part) => part.type)).toEqual([
      'stream-start',
      'reasoning-start',
      'reasoning-delta',
      'reasoning-end',
      'text-start',
      'text-delta',
      'text-end',
      'finish',
    ]);
  });

  it.each([true, false])('allows recovery across a parked call only after success (isError: %s)', async (isError) => {
    const turns = runner();
    const turn = fakeTurn();
    const decision = vi.fn<(allowed: boolean) => void>();

    const run: RunTurn = async (update, signal, beginContinuation) => {
      const response = await turn.run(update, signal, beginContinuation);

      decision(beginContinuation({ stopReason: 'end_turn' }));

      return response;
    };

    const first = await turns.start('ses_1', run);

    turns.call('ses_1', fakeCall('skill').call);

    const id = toolCallId(await readAll(first));
    const second = turns.resume('ses_1', [{ toolCallId: id, result: { ...RESULT, isError } }]);

    turn.finish({ stopReason: 'end_turn' });
    await readAll(second);

    expect(decision).toHaveBeenCalledExactlyOnceWith(!isError);
  });

  it('blocks recovery on a permission refusal even before a tool result arrives', async () => {
    const turns = runner();

    const run: RunTurn = (_update, _signal, beginContinuation) => {
      turns.refuse('ses_1', 'read', 'Permission denied');

      return Promise.resolve({ stopReason: beginContinuation({ stopReason: 'end_turn' }) ? 'end_turn' : 'refusal' });
    };

    const parts = await readAll(await turns.start('ses_1', run));

    expect(parts.at(-1)).toMatchObject({ finishReason: { raw: 'refusal' } });
  });

  it('streams a call that arrives while parked in the resumed model call, and parks again', async () => {
    const turns = runner();
    const turn = fakeTurn();
    const first = await turns.start('ses_1', turn.run);
    const one = fakeCall('skill');

    turns.call('ses_1', one.call);

    const id = toolCallId(await readAll(first));
    const two = fakeCall('question');

    turns.call('ses_1', two.call);

    const second = await readAll(turns.resume('ses_1', [{ toolCallId: id, result: RESULT }]));

    expect(second.map((part) => part.type)).toEqual(['stream-start', 'tool-call', 'finish']);
    expect(second[1]).toMatchObject({ toolName: 'question' });
  });

  it('lets a second model call for the same results replace the first', async () => {
    const turns = runner();
    const turn = fakeTurn();
    const first = await turns.start('ses_1', turn.run);

    turns.call('ses_1', fakeCall('skill').call);

    const id = toolCallId(await readAll(first));
    const replaced = readAll(turns.resume('ses_1', [{ toolCallId: id, result: RESULT }]));
    const second = turns.resume('ses_1', [{ toolCallId: id, result: RESULT }]);

    expect(await replaced).toEqual([{ type: 'stream-start', warnings: [] }]);

    turn.finish({ stopReason: 'end_turn' });

    expect((await readAll(second)).map((part) => part.type)).toEqual(['stream-start', 'finish']);
  });

  it('answers nothing-left when no turn issued the results', async () => {
    const turns = runner();
    const turn = fakeTurn();

    await turns.start('ses_1', turn.run);

    const parts = await readAll(turns.resume('ses_1', [{ toolCallId: 'unknown', result: RESULT }]));

    expect(parts).toEqual([
      { type: 'stream-start', warnings: [] },
      expect.objectContaining({ type: 'finish', finishReason: { unified: 'stop', raw: 'end_turn' } }),
    ]);
    expect(await readAll(turns.resume('ses_other', []))).toHaveLength(2);
  });

  it('cancels a parked turn when OpenCode interrupts the session, and leaves a streaming one alone', async () => {
    const turns = runner();
    const turn = fakeTurn();
    const stream = await turns.start('ses_1', turn.run);
    const skill = fakeCall('skill');

    turns.interrupt('ses_1');
    turns.interrupt('ses_unknown');

    expect(turn.signal()?.aborted).toBe(false);

    turns.call('ses_1', skill.call);

    const id = toolCallId(await readAll(stream));

    turns.interrupt('ses_1');

    expect(turn.signal()?.aborted).toBe(true);
    expect(skill.answers).toMatchObject([{ isError: true }]);

    await expect.poll(async () => (await readAll(turns.resume('ses_1', [{ toolCallId: id, result: RESULT }]))).length).toBe(2);
  });

  it('cancels a parked turn when new user input arrives, then starts the new one', async () => {
    const turns = runner();
    const old = fakeTurn();
    const first = await turns.start('ses_1', old.run);

    turns.call('ses_1', fakeCall('skill').call);
    await readAll(first);

    const next = fakeTurn();
    const second = await turns.start('ses_1', next.run);

    expect(old.signal()?.aborted).toBe(true);

    next.update(text('New'));
    next.finish({ stopReason: 'end_turn' });

    expect((await readAll(second)).map((part) => part.type)).toContain('text-delta');
  });

  it('cancels a streaming turn when new user input arrives', async () => {
    const turns = runner();
    const old = fakeTurn();
    const first = await turns.start('ses_1', old.run);
    const read = readAll(first);
    const next = fakeTurn();

    await turns.start('ses_1', next.run);

    expect(old.signal()?.aborted).toBe(true);

    expect((await read).at(-1)).toEqual({
      type: 'error',
      error: new Error(
        'The session moved on (new input, a compaction you asked for, or its deletion), so its open turn was cancelled.',
      ),
    });
  });

  it('cancels the whole turn when agy cuts a parked call, and streams what it said to the late result', async () => {
    const turns = runner();
    const turn = fakeTurn();
    const first = await turns.start('ses_1', turn.run);
    const skill = fakeCall('skill');

    turns.call('ses_1', skill.call);

    const id = toolCallId(await readAll(first));

    turn.update(text('Still waiting.'));

    // agy's 3-minute limit: it cancels the call; the plugin cancels the turn (session/cancel).
    skill.cancel();

    expect(turn.signal()?.aborted).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 0));

    const rest = await readAll(turns.resume('ses_1', [{ toolCallId: id, result: RESULT }]));

    expect(skill.answers).toEqual([]);
    expect(rest.map((part) => part.type)).toEqual(['stream-start', 'text-start', 'text-delta', 'text-end', 'error']);

    expect(rest.at(-1)).toEqual({
      type: 'error',
      error: new Error(
        'agy stopped waiting for the OpenCode tool "skill" after 0 s (its limit for an MCP tool call is 3 minutes), so the turn was cancelled. OpenCode had not returned its result.',
      ),
    });

    expect(await readAll(turns.resume('ses_1', [{ toolCallId: id, result: RESULT }]))).toHaveLength(2);
  });

  it('cancels the turn when agy cuts a call during the settle window, and ignores a cut after the end', async () => {
    const turns = runner({ settle: 1_000 });
    const turn = fakeTurn();
    const stream = await turns.start('ses_1', turn.run);
    const skill = fakeCall('skill');

    turns.call('ses_1', skill.call);
    skill.cancel();

    expect((await readAll(stream)).at(-1)).toEqual({
      type: 'error',
      error: new Error(
        'agy stopped waiting for the OpenCode tool "skill" after 0 s (its limit for an MCP tool call is 3 minutes), so the turn was cancelled. The step had not parked yet, so OpenCode could not return the result.',
      ),
    });

    const other = fakeTurn();
    const second = await turns.start('ses_2', other.run);
    const late = fakeCall('skill');

    turns.call('ses_2', late.call);
    other.finish({ stopReason: 'end_turn' });
    await readAll(second);
    late.cancel();

    expect(other.signal()?.aborted).toBe(false);
  });

  it.each(['end_turn', 'rejection'])('keeps the first cut reason when ACP races cancellation with %s', async (outcome) => {
    const turns = runner();
    const controller = new AbortController();

    const { promise, resolve, reject } = Promise.withResolvers<PromptResponse>();

    const stream = await turns.start('ses_1', () => promise, controller.signal);
    const skill = fakeCall('skill');

    turns.call('ses_1', skill.call);
    skill.cancel();
    controller.abort();

    if (outcome === 'end_turn') {
      resolve({ stopReason: 'end_turn' });
    } else {
      reject(new Error('connection closed'));
    }

    expect((await readAll(stream)).at(-1)).toMatchObject({
      type: 'error',
      error: expect.objectContaining({ message: expect.stringContaining('agy stopped waiting for the OpenCode tool "skill"') }),
    });
  });

  it('answers a call of the parked step that came back without a result as an error, not later ones', async () => {
    const turns = runner();
    const turn = fakeTurn();
    const first = await turns.start('ses_1', turn.run);
    const one = fakeCall('skill');
    const two = fakeCall('question');

    turns.call('ses_1', one.call);
    turns.call('ses_1', two.call);

    const ids = (await readAll(first)).flatMap((part) => (part.type === 'tool-call' ? [part.toolCallId] : []));
    const three = fakeCall('execute');

    // Arrives while parked: OpenCode has not seen it yet.
    turns.call('ses_1', three.call);

    const second = turns.resume('ses_1', [{ toolCallId: String(ids[0]), result: RESULT }]);

    expect(one.answers).toEqual([RESULT]);

    expect(two.answers).toMatchObject([
      { isError: true, content: [{ text: 'The turn ended before OpenCode ran this tool.' }] },
    ]);

    expect(three.answers).toEqual([]);
    expect((await readAll(second)).map((part) => part.type)).toEqual(['stream-start', 'tool-call', 'finish']);
  });

  it("parks only once agy's own tool calls of the step have their results", async () => {
    const turns = runner();
    const turn = fakeTurn();
    const stream = await turns.start('ses_1', turn.run);
    const read = readAll(stream);

    turn.update({ sessionUpdate: 'tool_call', toolCallId: 'own-1', title: 'Read', kind: 'read', status: 'in_progress' });
    turns.call('ses_1', fakeCall('skill').call);

    // Past the settle window: still open, waiting for agy's own tool.
    await new Promise((resolve) => setTimeout(resolve, 30));

    turn.update(text('meanwhile'));
    turn.update({ sessionUpdate: 'tool_call_update', toolCallId: 'own-1', status: 'completed' });

    expect((await read).map((part) => part.type)).toEqual([
      'stream-start',
      'tool-call',
      'tool-call',
      'text-start',
      'text-delta',
      'tool-result',
      'text-end',
      'finish',
    ]);
  });

  it('bounds the whole step from its first call, even if another call restarts the settle window', async () => {
    vi.useFakeTimers();

    const turns = runner({ settle: 300 });
    const turn = fakeTurn();
    const stream = await turns.start('ses_1', turn.run);
    const read = readAll(stream);

    turn.update({ sessionUpdate: 'tool_call', toolCallId: 'daemon', title: 'dev', status: 'in_progress' });
    turns.call('ses_1', fakeCall('first').call);
    await vi.advanceTimersByTimeAsync(14_900);
    turns.call('ses_1', fakeCall('second').call);
    await vi.advanceTimersByTimeAsync(100);

    const parts = await read;

    expect(parts.filter((part) => part.type === 'tool-call').map((part) => part.toolName)).toEqual(['tool', 'first', 'second']);
    expect(parts.at(-1)).toMatchObject({ type: 'finish', finishReason: { unified: 'tool-calls' } });
  });

  it("parks after the wait limit when agy's own call never settles, so the bridged call reaches OpenCode", async () => {
    const turns = runner({ parkWait: 30 });
    const turn = fakeTurn();
    const stream = await turns.start('ses_1', turn.run);
    const read = readAll(stream);
    const execute = fakeCall('execute');

    // A command agy left running in the background: its tool call stays open (agy 1.5.30, `IsDaemon`).
    turn.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'daemon',
      title: 'bun run dev',
      kind: 'execute',
      status: 'in_progress',
    });
    turns.call('ses_1', execute.call);

    const parts = await read;

    expect(parts.map((part) => part.type)).toEqual(['stream-start', 'tool-call', 'tool-call', 'tool-result', 'finish']);

    expect(parts[3]).toMatchObject({
      toolCallId: 'daemon',
      result: { output: 'Still running in agy: its result goes to agy, not to this step.' },
      isError: false,
    });

    expect(parts.at(-1)).toMatchObject({ finishReason: { unified: 'tool-calls' } });

    // The daemon's late end belongs to agy only; the result reaches agy as usual.
    turn.update({ sessionUpdate: 'tool_call_update', toolCallId: 'daemon', status: 'failed' });

    const bridged = parts.find((part) => part.type === 'tool-call' && part.toolCallId.startsWith('opencode-'));
    const rest = turns.resume('ses_1', [
      { toolCallId: bridged?.type === 'tool-call' ? bridged.toolCallId : '', result: RESULT },
    ]);

    expect(execute.answers).toEqual([RESULT]);

    turn.finish({ stopReason: 'end_turn' });

    expect((await readAll(rest)).map((part) => part.type)).toEqual(['stream-start', 'finish']);
  });

  it('shows why OpenCode refused one of agy’s calls in that call’s result, and ignores a session with no turn', async () => {
    const turns = runner();
    const turn = fakeTurn();
    const stream = await turns.start('ses_1', turn.run);

    turns.refuse('ses_none', 'lsof', 'Permission denied: shell');
    turn.update({ sessionUpdate: 'tool_call', toolCallId: 'lsof', title: 'lsof', kind: 'execute', status: 'pending' });
    turns.refuse('ses_1', 'lsof', 'Permission denied: shell');
    turn.update({ sessionUpdate: 'tool_call_update', toolCallId: 'lsof', status: 'failed', rawOutput: 'user denied' });
    turn.finish({ stopReason: 'end_turn' });

    expect(await readAll(stream)).toContainEqual(
      expect.objectContaining({
        type: 'tool-result',
        result: { output: 'OpenCode refused this call: Permission denied: shell\n\nuser denied' },
      }),
    );
  });

  it("hides agy's calls to the bridge only for tools bridged for the session", async () => {
    const turns = createTurnRunner({ settle: 5, offered: (sessionID) => new Set(sessionID === 'ses_1' ? ['skill'] : []) });

    runners.push(turns);

    const turn = fakeTurn();
    const stream = await turns.start('ses_1', turn.run);

    turn.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'm1',
      title: 'skill',
      name: 'mcp_opencode_skill',
      status: 'pending',
    });

    turn.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'm2',
      title: 'db',
      name: 'mcp_opencode_db_query',
      status: 'completed',
    });

    turn.finish({ stopReason: 'end_turn' });

    const parts = await readAll(stream);

    expect(parts.flatMap((part) => (part.type === 'tool-call' ? [part.toolName] : []))).toEqual(['mcp_opencode_db_query']);
  });

  it('parks cleanly on disambiguated mcp_opencode_<8-hex>_<tool> updates without deadlocking', async () => {
    const turns = createTurnRunner({ settle: 5, offered: (sessionID) => new Set(sessionID === 'ses_1' ? ['skill'] : []) });

    runners.push(turns);

    const turn = fakeTurn();
    const first = await turns.start('ses_1', turn.run);
    const skill = fakeCall('skill', { name: 'tdd' });

    turn.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'm1',
      title: 'mcp_opencode_b4823f84_skill',
      name: 'mcp_opencode_b4823f84_skill',
      kind: 'other',
      status: 'pending',
    });
    turns.call('ses_1', skill.call);

    const parked = await readAll(first);
    const id = toolCallId(parked);

    expect(parked.map((part) => part.type)).toEqual(['stream-start', 'tool-call', 'finish']);
    expect(parked[1]).toMatchObject({ toolName: 'skill', input: '{"name":"tdd"}' });
    expect(parked.at(-1)).toMatchObject({ finishReason: { unified: 'tool-calls', raw: 'tool_calls' } });

    const second = turns.resume('ses_1', [{ toolCallId: id, result: RESULT }]);

    expect(skill.answers).toEqual([RESULT]);

    turn.update({ sessionUpdate: 'tool_call_update', toolCallId: 'm1', status: 'completed' });
    turn.finish({ stopReason: 'end_turn' });

    expect((await readAll(second)).map((part) => part.type)).toEqual(['stream-start', 'finish']);
  });

  it('ignores the cancellation of a model call that already closed with unread parts', async () => {
    const turns = runner();
    const turn = fakeTurn();
    const first = await turns.start('ses_1', turn.run);

    turns.call('ses_1', fakeCall('skill').call);
    turn.update(text('before'));

    // Parked, unread.
    await new Promise((resolve) => setTimeout(resolve, 30));

    // Read up to the tool call; its `finish` stays queued in the closed stream.
    const reader = first.getReader();
    const read: StreamPart[] = [];

    while (read.at(-1)?.type !== 'tool-call') {
      const { value } = await reader.read();

      if (value) {
        read.push(value);
      }
    }

    const second = turns.resume('ses_1', [{ toolCallId: toolCallId(read), result: RESULT }]);

    await reader.cancel();

    expect(turn.signal()?.aborted).toBe(false);

    turn.finish({ stopReason: 'end_turn' });

    expect((await readAll(second)).at(-1)).toMatchObject({ type: 'finish', finishReason: { unified: 'stop' } });
  });

  it('waits a bounded time for the previous turn, and stops waiting when the new call aborts', async () => {
    const turns = runner({ previousTurnTimeout: 20 });
    await turns.start('ses_1', stuck);

    // The previous turn never ends: dropped after the timeout.
    const next = fakeTurn();
    const stream = await turns.start('ses_1', next.run);

    next.finish({ stopReason: 'end_turn' });

    expect((await readAll(stream)).at(-1)).toMatchObject({ type: 'finish' });

    await turns.start('ses_2', stuck);

    const controller = new AbortController();
    const waiting = turns.close('ses_2', controller.signal);

    controller.abort(new Error('stopped'));

    await expect(waiting).rejects.toThrow('stopped');
    await expect(turns.close('ses_2', AbortSignal.abort(new Error('already')))).rejects.toThrow('already');
    expect(await turns.close('ses_none')).toBe(false);
    expect(await turns.close('ses_2')).toBe(true);
    expect(await turns.close('ses_2')).toBe(false);
  });

  it('reports pending and cut-kept bridged tool calls for a session', async () => {
    const turns = runner();
    const turn = fakeTurn();
    const stream = await turns.start('ses_1', turn.run);
    const skill = fakeCall('skill');

    expect(turns.hasPending('ses_1', 'opencode-none')).toBe(false);

    turns.call('ses_1', skill.call);

    const id = toolCallId(await readAll(stream));

    expect(turns.hasPending('ses_1', id)).toBe(true);
    expect(turns.hasPending('ses_1', 'opencode-other')).toBe(false);
    expect(turns.hasPending('ses_other', id)).toBe(false);

    // When agy cuts the call at its 3-minute limit, the ended turn stays kept until the late result arrives.
    skill.cancel();

    expect(turns.hasPending('ses_1', id)).toBe(true);

    expect(await turns.close('ses_1')).toBe(true);
    expect(turns.hasPending('ses_1', id)).toBe(false);
  });

  it('keeps the last parked call recoverable when ACP ends before its result arrives', async () => {
    const turns = runner();
    const turn = fakeTurn();
    const stream = await turns.start('ses_1', turn.run);
    const skill = fakeCall('skill');

    turns.call('ses_1', skill.call);

    const id = toolCallId(await readAll(stream));

    turn.fail(new Error('connection closed'));
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(turns.hasPending('ses_1', id)).toBe(true);

    const resumed = turns.resume('ses_1', [{ toolCallId: id, result: RESULT }]);

    expect(await readAll(resumed)).toEqual([
      { type: 'stream-start', warnings: [] },
      { type: 'error', error: new Error('connection closed') },
    ]);

    expect(turns.hasPending('ses_1', id)).toBe(false);
  });

  it('cancels a parked turn after its time limit', async () => {
    const turns = runner({ ttl: 10 });
    const turn = fakeTurn();
    const stream = await turns.start('ses_1', turn.run);

    turns.call('ses_1', fakeCall('skill').call);
    await readAll(stream);

    await expect.poll(() => turn.signal()?.aborted).toBe(true);
  });

  it('drops a turn that ended while parked after the time limit', async () => {
    const turns = runner({ ttl: 20 });
    const turn = fakeTurn();
    const stream = await turns.start('ses_1', turn.run);
    const skill = fakeCall('skill');

    turns.call('ses_1', skill.call);

    const id = toolCallId(await readAll(stream));

    skill.cancel();
    turn.finish({ stopReason: 'end_turn' });

    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(await readAll(turns.resume('ses_1', [{ toolCallId: id, result: RESULT }]))).toHaveLength(2);
  });

  it("cancels the turn when the model call's signal aborts, before or during the stream", async () => {
    const turns = runner();
    const turn = fakeTurn();
    const controller = new AbortController();
    const stream = await turns.start('ses_1', turn.run, controller.signal);

    controller.abort();

    expect(turn.signal()?.aborted).toBe(true);

    expect((await readAll(stream)).at(-1)).toEqual({
      type: 'error',
      error: new Error('OpenCode aborted the model call, so the turn was cancelled.'),
    });

    const again = fakeTurn();
    const first = await turns.start('ses_2', again.run);

    turns.call('ses_2', fakeCall('skill').call);

    const id = toolCallId(await readAll(first));

    await readAll(turns.resume('ses_2', [{ toolCallId: id, result: RESULT }], AbortSignal.abort()));

    expect(again.signal()?.aborted).toBe(true);
  });

  it('cancels the turn when OpenCode stops reading the stream', async () => {
    const turns = runner();
    const turn = fakeTurn();
    const stream = await turns.start('ses_1', turn.run);

    turns.call('ses_1', fakeCall('skill').call);
    await stream.cancel();

    expect(turn.signal()?.aborted).toBe(true);

    // The settle window ends with nothing left to park.
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

  it('streams an error when the turn fails, and ignores updates after the end', async () => {
    const turns = runner();
    const turn = fakeTurn();
    const stream = await turns.start('ses_1', turn.run);

    turn.fail(new Error('agy exited'));

    const parts = await readAll(stream);

    turn.update(text('late'));

    expect(parts).toEqual([
      { type: 'stream-start', warnings: [] },
      { type: 'error', error: new Error('agy exited') },
    ]);
  });

  it('answers a call with no turn with an error', () => {
    const turns = runner();
    const orphan = fakeCall('skill');

    turns.call('ses_none', orphan.call);

    expect(orphan.answers).toHaveLength(1);
  });

  it('answers a call for a turn already cancelled with an error', async () => {
    const turns = runner();
    const turn = fakeTurn();
    const controller = new AbortController();

    await turns.start('ses_1', () => new Promise<PromptResponse>(() => {}), controller.signal);
    controller.abort();

    const late = fakeCall('skill');

    turns.call('ses_1', late.call);

    expect(late.answers).toMatchObject([{ isError: true }]);
    expect(turn.signal()).toBeUndefined();
  });

  it('uses the production timings by default', async () => {
    const turns = createTurnRunner();
    const turn = fakeTurn();
    const stream = await turns.start('ses_1', turn.run);

    turn.finish({ stopReason: 'end_turn' });

    expect((await readAll(stream)).map((part) => part.type)).toEqual(['stream-start', 'finish']);

    turns.dispose();
  });

  it('cancels every turn on dispose', async () => {
    const turns = runner();
    const turn = fakeTurn();
    const stream = await turns.start('ses_1', turn.run);

    turns.call('ses_1', fakeCall('skill').call);
    await readAll(stream);
    turns.dispose();
    turns.dispose();

    expect(turn.signal()?.aborted).toBe(true);
  });
});
