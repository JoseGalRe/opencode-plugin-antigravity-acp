import { describe, expect, it } from 'vite-plus/test';

import { isBridgedToolName } from '../tools/tools.ts';

import { createTurnTranslator } from './turn.ts';

describe('createTurnTranslator', () => {
  it('streams thoughts and text as separate blocks, closing each before the next opens', () => {
    const translator = createTurnTranslator();

    const parts = [
      ...translator.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Hmm' } }),
      ...translator.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hel' } }),
      ...translator.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'lo' } }),
      ...translator.finish({ stopReason: 'end_turn' }),
    ];

    expect(parts.map((part) => part.type)).toEqual([
      'reasoning-start',
      'reasoning-delta',
      'reasoning-end',
      'text-start',
      'text-delta',
      'text-delta',
      'text-end',
      'finish',
    ]);

    expect(parts).toContainEqual({ type: 'text-delta', id: 'text-2', delta: 'lo' });
  });

  it('closes an open text or reasoning block on usage_update so interim replies end while background commands run', () => {
    const translator = createTurnTranslator();

    const started = translator.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'bg',
      name: 'run_command',
      title: 'pnpm test',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { CommandLine: 'pnpm test', WaitMsBeforeAsync: 500 },
    });

    const thought = translator.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Waiting' } });
    const thoughtEnded = translator.update({ sessionUpdate: 'usage_update', used: 100, size: 1_048_576 });
    const interim = translator.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Running.' } });
    const interimEnded = translator.update({ sessionUpdate: 'usage_update', used: 200, size: 1_048_576 });

    const settled = translator.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'bg',
      status: 'completed',
      rawOutput: { exit_code: 0, output: 'ok' },
    });

    const final = translator.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } });
    const finalEnded = translator.update({ sessionUpdate: 'usage_update', used: 300, size: 1_048_576 });
    const closing = translator.finish({ stopReason: 'end_turn' });

    expect(started.map((part) => part.type)).toEqual(['tool-call']);
    expect(thought.map((part) => part.type)).toEqual(['reasoning-start', 'reasoning-delta']);
    expect(thoughtEnded).toEqual([{ type: 'reasoning-end', id: 'reasoning-1' }]);
    expect(interim.map((part) => part.type)).toEqual(['text-start', 'text-delta']);
    expect(interimEnded).toEqual([{ type: 'text-end', id: 'text-2' }]);
    expect(settled.map((part) => part.type)).toEqual(['tool-result']);

    expect(final).toEqual([
      { type: 'text-start', id: 'text-3' },
      { type: 'text-delta', id: 'text-3', delta: 'Done.' },
    ]);

    expect(finalEnded).toEqual([{ type: 'text-end', id: 'text-3' }]);
    expect(closing.map((part) => part.type)).toEqual(['finish']);
  });

  it('reports agy’s tools as provider-executed calls with their results', () => {
    const translator = createTurnTranslator();

    const parts = [
      ...translator.update({
        sessionUpdate: 'tool_call',
        toolCallId: 'c1',
        title: 'List files',
        kind: 'execute',
        rawInput: { command: 'ls' },
      }),
      ...translator.update({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'c1',
        status: 'completed',
        content: [
          { type: 'content', content: { type: 'text', text: 'a.txt' } },
          { type: 'diff', path: '/repo/b.txt', newText: 'b' },
        ],
      }),
    ];

    expect(parts).toEqual([
      {
        type: 'tool-call',
        toolCallId: 'c1',
        toolName: 'execute',
        input: JSON.stringify({ title: 'List files', command: 'ls', description: 'List files' }),
        providerExecuted: true,
        dynamic: true,
      },
      {
        type: 'tool-result',
        toolCallId: 'c1',
        toolName: 'execute',
        result: { output: 'a.txt\n\nCreated /repo/b.txt' },
        isError: false,
        dynamic: true,
      },
    ]);
  });

  it('hands one of agy’s calls over to OpenCode: settles it once and streams nothing more of it', () => {
    const translator = createTurnTranslator();

    translator.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'ask',
      name: 'ask_question',
      title: 'Run ask_question',
      status: 'pending',
    });

    expect(translator.unsettled()).toBe(true);

    expect(translator.handOver('ask')).toEqual([
      {
        type: 'tool-result',
        toolCallId: 'ask',
        toolName: 'ask_question',
        result: { output: 'Asked in OpenCode: the answer follows there.' },
        isError: false,
        dynamic: true,
      },
    ]);

    expect(translator.unsettled()).toBe(false);
    expect(translator.handOver('ask')).toEqual([]);
    expect(translator.update({ sessionUpdate: 'tool_call_update', toolCallId: 'ask', status: 'completed' })).toEqual([]);

    // A call handed over before agy reported it is never streamed.
    expect(translator.handOver('late')).toEqual([]);

    expect(
      translator.update({ sessionUpdate: 'tool_call', toolCallId: 'late', name: 'ask_question', title: 'Run ask_question' }),
    ).toEqual([]);
  });

  it('gives unknown file tools a path and keeps a path or description of their own', () => {
    const translator = createTurnTranslator();

    const file = translator.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'f1',
      title: 'File Repos/app/src/a.ts',
      name: 'custom_edit',
      rawInput: { Path: '/home/me/Repos/app/src/a.ts', Target: 'a', Replacement: 'b' },
    });

    const own = translator.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'f2',
      title: 'Search',
      name: 'search',
      rawInput: { path: '/repo', Path: '/other' },
    });

    expect(file).toContainEqual(
      expect.objectContaining({
        input: JSON.stringify({
          title: 'File Repos/app/src/a.ts',
          Path: '/home/me/Repos/app/src/a.ts',
          Target: 'a',
          Replacement: 'b',
          path: '/home/me/Repos/app/src/a.ts',
        }),
      }),
    );

    expect(own).toContainEqual(
      expect.objectContaining({ input: JSON.stringify({ title: 'Search', path: '/repo', Path: '/other' }) }),
    );
  });

  it('marks failed tools as errors and settles unfinished ones when the turn ends', () => {
    const translator = createTurnTranslator();

    translator.update({ sessionUpdate: 'tool_call', toolCallId: 'failed', title: 'Read', kind: 'read' });
    translator.update({ sessionUpdate: 'tool_call', toolCallId: 'running', title: 'Build', kind: 'execute' });

    const failed = translator.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'failed',
      status: 'failed',
      rawOutput: 'no such file',
    });

    const closing = translator.finish({ stopReason: 'refusal' });

    expect(failed).toContainEqual(expect.objectContaining({ type: 'tool-result', toolCallId: 'failed', isError: true }));

    expect(closing[0]).toMatchObject({
      type: 'tool-result',
      toolCallId: 'running',
      result: { output: 'Not finished: the turn ended (refusal).' },
      isError: true,
    });

    expect(closing.at(-1)).toMatchObject({ type: 'finish', finishReason: { unified: 'content-filter', raw: 'refusal' } });
  });

  it('keeps the fork point and usage of a cancelled turn before reporting the failure', () => {
    const translator = createTurnTranslator(undefined, 'acp-1');

    translator.update({ sessionUpdate: 'tool_call', toolCallId: 'running', title: 'Build', kind: 'execute' });
    translator.update({ sessionUpdate: 'agent_message_chunk', messageId: 'step-1', content: { type: 'text', text: 'Hi' } });

    const closing = translator.finish({ stopReason: 'cancelled' }, 'agy stopped waiting for the OpenCode tool "execute".');

    expect(closing.map((part) => part.type)).toEqual(['text-end', 'tool-result', 'finish', 'error']);

    expect(closing[2]).toMatchObject({
      providerMetadata: { antigravity: { sessionId: 'acp-1', messageId: 'step-1' } },
      finishReason: { raw: 'cancelled' },
    });

    expect(closing.at(-1)).toEqual({ type: 'error', error: new Error('agy stopped waiting for the OpenCode tool "execute".') });

    const measured = createTurnTranslator();

    measured.update({ sessionUpdate: 'usage_update', used: 321, size: 1_000 });

    expect(measured.finish({ stopReason: 'cancelled' })).toMatchObject([
      { type: 'finish', usage: { inputTokens: { noCache: 321 } } },
      { type: 'error' },
    ]);

    expect(createTurnTranslator().finish({ stopReason: 'cancelled' })).toEqual([
      { type: 'error', error: new Error('agy cancelled the turn without giving a reason.') },
    ]);
  });

  it('settles agy’s calls still running as running in agy, once, so the step can park', () => {
    const translator = createTurnTranslator();

    translator.update({ sessionUpdate: 'tool_call', toolCallId: 'done', title: 'List', kind: 'execute', status: 'completed' });
    translator.update({ sessionUpdate: 'tool_call', toolCallId: 'daemon', title: 'Start dev server', kind: 'execute' });

    expect(translator.unsettled()).toBe(true);

    expect(translator.release()).toEqual([
      {
        type: 'tool-result',
        toolCallId: 'daemon',
        toolName: 'execute',
        result: { output: 'Still running in agy: its result goes to agy, not to this step.' },
        isError: false,
        dynamic: true,
      },
    ]);

    expect(translator.unsettled()).toBe(false);
    expect(translator.release()).toEqual([]);
    expect(translator.update({ sessionUpdate: 'tool_call_update', toolCallId: 'daemon', status: 'failed' })).toEqual([]);
  });

  it('puts the reason OpenCode refused a call before agy’s own text when that call fails', () => {
    const translator = createTurnTranslator();

    translator.update({ sessionUpdate: 'tool_call', toolCallId: 'lsof', title: 'lsof -iTCP:5289', kind: 'execute' });
    translator.update({ sessionUpdate: 'tool_call', toolCallId: 'quiet', title: 'ls', kind: 'execute' });
    translator.update({ sessionUpdate: 'tool_call', toolCallId: 'ran', title: 'pwd', kind: 'execute' });
    translator.refuse('lsof', 'an older reason');
    translator.refuse('lsof', 'Permission shell needs approval, and nobody is present to give it');
    translator.refuse('quiet', 'Permission denied: shell');
    translator.refuse('ran', 'Permission denied: shell');

    const denied = translator.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'lsof',
      status: 'failed',
      rawOutput: 'user denied permission to run command',
    });

    expect(denied).toContainEqual(
      expect.objectContaining({
        type: 'tool-result',
        toolCallId: 'lsof',
        result: {
          output:
            'OpenCode refused this call: Permission shell needs approval, and nobody is present to give it\n\nuser denied permission to run command',
        },
        isError: true,
      }),
    );

    expect(translator.update({ sessionUpdate: 'tool_call_update', toolCallId: 'quiet', status: 'failed' })).toContainEqual(
      expect.objectContaining({ result: { output: 'OpenCode refused this call: Permission denied: shell' }, isError: true }),
    );

    // A call that completed despite a refusal recorded for it keeps its own result.
    expect(
      translator.update({ sessionUpdate: 'tool_call_update', toolCallId: 'ran', status: 'completed', rawOutput: '/repo' }),
    ).toContainEqual(expect.objectContaining({ result: { output: '/repo' }, isError: false }));
  });

  it('reports the context usage agy last sent when the turn has no token counts', () => {
    const translator = createTurnTranslator();

    translator.update({ sessionUpdate: 'usage_update', used: 4200, size: 1_000_000 });

    expect(translator.finish({ stopReason: 'max_tokens' }).at(-1)).toMatchObject({
      finishReason: { unified: 'length' },
      usage: { inputTokens: { total: 4200, noCache: 4200 } },
    });
  });

  it('reports the turn’s token counts where OpenCode reads them', () => {
    const translator = createTurnTranslator();

    translator.update({ sessionUpdate: 'usage_update', used: 11_461, size: 1_048_576 });

    // A second turn as agy 1.5.16 sent it: input excludes the cache reads, output includes the thoughts.
    const response = {
      stopReason: 'end_turn',
      usage: {
        inputTokens: 2144,
        outputTokens: 26,
        cachedReadTokens: 9291,
        cachedWriteTokens: 0,
        thoughtTokens: 25,
        totalTokens: 11_461,
      },
    } as const;

    expect(translator.finish(response).at(-1)).toMatchObject({
      usage: {
        inputTokens: { total: 11_435, noCache: 2144, cacheRead: 9291, cacheWrite: 0 },
        outputTokens: { total: 26, text: 1, reasoning: 25 },
      },
    });
  });

  it('ignores token counts that are not counts', () => {
    const translator = createTurnTranslator();

    translator.update({ sessionUpdate: 'usage_update', used: 300, size: 1_048_576 });

    const response = { stopReason: 'end_turn', usage: { inputTokens: -1, outputTokens: 'many' } } as const;

    expect(translator.finish(response).at(-1)).toMatchObject({ usage: { inputTokens: { total: 300, noCache: 300 } } });
  });

  it('caps multi-step cumulative usage to the context occupancy from usage_update', () => {
    const translator = createTurnTranslator();

    translator.update({ sessionUpdate: 'usage_update', used: 150_000, size: 1_048_576 });

    // A multi-step turn where agy sums every internal model call (1.55M total) while the context window holds 150k.
    const response = {
      stopReason: 'end_turn',
      usage: {
        inputTokens: 150_000,
        outputTokens: 10_000,
        cachedReadTokens: 1_400_000,
        cachedWriteTokens: 0,
        thoughtTokens: 8_000,
        totalTokens: 1_560_000,
      },
    } as const;

    expect(translator.finish(response).at(-1)).toMatchObject({
      usage: {
        inputTokens: { total: 140_000, noCache: 13_548, cacheRead: 126_452, cacheWrite: 0 },
        outputTokens: { total: 10_000, text: 2_000, reasoning: 8_000 },
      },
    });
  });

  it('falls back to usage_update when cumulative output exceeds the post-compaction context', () => {
    const translator = createTurnTranslator();

    translator.update({ sessionUpdate: 'usage_update', used: 5_000, size: 1_048_576 });

    const response = {
      stopReason: 'end_turn',
      usage: {
        inputTokens: 100_000,
        outputTokens: 12_000,
        cachedReadTokens: 500_000,
      },
    } as const;

    expect(translator.finish(response).at(-1)).toMatchObject({
      usage: {
        inputTokens: { total: 5_000, noCache: 833, cacheRead: 4_167, cacheWrite: undefined },
        outputTokens: { total: undefined, text: undefined, reasoning: undefined },
      },
    });

    const zeroInput = createTurnTranslator();
    const zeroResponse = { stopReason: 'end_turn', usage: { inputTokens: 0, outputTokens: 200 } } as const;

    zeroInput.update({ sessionUpdate: 'usage_update', used: 100, size: 1_048_576 });
    expect(zeroInput.finish(zeroResponse).at(-1)).toMatchObject({
      usage: {
        inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: undefined, text: undefined, reasoning: undefined },
      },
    });
  });

  it('handles edge cases in updates, tool content, raw outputs and usage', () => {
    const translator = createTurnTranslator();

    // Non-text chunks and unhandled session updates emit nothing.
    expect(
      translator.update({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'image', data: 'AA==', mimeType: 'image/png' },
      }),
    ).toEqual([]);

    expect(
      translator.update({
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'image', data: 'AA==', mimeType: 'image/png' },
      }),
    ).toEqual([]);

    expect(translator.update({ sessionUpdate: 'available_commands_update', availableCommands: [] })).toEqual([]);

    // Tool call with no name/kind/title and non-object rawInput, updated with title and all content types.
    const started = translator.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 't1',
      rawInput: 'plain',
    });

    expect(started).toEqual([
      {
        type: 'tool-call',
        toolCallId: 't1',
        toolName: 'tool',
        input: JSON.stringify({ title: 'tool', input: 'plain' }),
        providerExecuted: true,
        dynamic: true,
      },
    ]);

    expect(translator.update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', title: 'Renamed' })).toEqual([]);

    const completed = translator.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 't1',
      status: 'completed',
      content: [
        { type: 'content', content: { type: 'image', data: 'AA==', mimeType: 'image/png' } },
        { type: 'diff', path: '/repo/a.txt', oldText: 'old', newText: 'new' },
        { type: 'terminal', terminalId: 'term-1' },
        { type: 'other' } as never,
      ],
    });

    expect(completed).toEqual([
      {
        type: 'tool-result',
        toolCallId: 't1',
        toolName: 'tool',
        result: { output: '[image]\n\nEdited /repo/a.txt\n\n[terminal term-1]' },
        isError: false,
        dynamic: true,
      },
    ]);

    // Tool call arriving directly as a tool_call_update with object rawOutput and empty rawOutput.
    const direct = translator.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 't2',
      status: 'completed',
      rawOutput: { ok: true },
    });

    expect(direct).toMatchObject([
      { type: 'tool-call', toolCallId: 't2' },
      { type: 'tool-result', toolCallId: 't2', result: { output: '{"ok":true}' } },
    ]);

    const empty = translator.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 't3',
      status: 'completed',
    });

    expect(empty).toMatchObject([
      { type: 'tool-call', toolCallId: 't3' },
      { type: 'tool-result', toolCallId: 't3', result: { output: '' } },
    ]);

    // Usage without thoughtTokens (both uncapped and capped) and null usage.
    const uncapped = createTurnTranslator();

    expect(
      uncapped.finish({ stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5 } } as never).at(-1),
    ).toMatchObject({ usage: { outputTokens: { total: 5, text: 5, reasoning: undefined } } });

    const capped = createTurnTranslator();

    capped.update({ sessionUpdate: 'usage_update', used: 100, size: 1_000 });

    expect(
      capped.finish({ stopReason: 'end_turn', usage: { inputTokens: 200, outputTokens: 20 } } as never).at(-1),
    ).toMatchObject({ usage: { inputTokens: { total: 80, noCache: 80 }, outputTokens: { total: 20, text: 20 } } });

    const nullUsage = createTurnTranslator();

    expect(nullUsage.finish({ stopReason: 'end_turn', usage: null } as never).at(-1)).toMatchObject({
      usage: { inputTokens: { total: undefined, noCache: undefined } },
    });
  });

  it('does not stream agy’s calls to the bridge, which OpenCode shows as the tool it runs', () => {
    const offered = new Set(['skill', 'question']);
    const translator = createTurnTranslator((name) => isBridgedToolName(name, offered));

    const hidden = [
      ...translator.update({
        sessionUpdate: 'tool_call',
        toolCallId: 'mcp-1',
        title: 'mcp_opencode_skill',
        name: 'mcp_opencode_skill',
        kind: 'other',
        status: 'pending',
        rawInput: { name: 'tdd', toolSummary: 'Load a skill' },
      }),
      ...translator.update({ sessionUpdate: 'tool_call_update', toolCallId: 'mcp-1', status: 'completed' }),
      ...translator.update({ sessionUpdate: 'tool_call_update', toolCallId: 'mcp-2', name: 'mcp_opencode_question' }),
      ...translator.update({ sessionUpdate: 'tool_call_update', toolCallId: 'mcp-2', status: 'failed' }),
      ...translator.update({
        sessionUpdate: 'tool_call',
        toolCallId: 'mcp-3',
        title: 'mcp_opencode_b4823f84_skill',
        name: 'mcp_opencode_b4823f84_skill',
        kind: 'other',
        status: 'pending',
      }),
      ...translator.update({ sessionUpdate: 'tool_call_update', toolCallId: 'mcp-3', status: 'completed' }),
    ];

    expect(hidden).toEqual([]);
    expect(translator.unsettled()).toBe(false);

    // Another server's tool whose name only starts like the bridge's is agy's to show.
    expect(
      translator.update({
        sessionUpdate: 'tool_call',
        toolCallId: 'db-1',
        title: 'Query',
        name: 'mcp_opencode_db_query',
        kind: 'other',
      }),
    ).toMatchObject([{ type: 'tool-call', toolCallId: 'db-1', toolName: 'mcp_opencode_db_query', providerExecuted: true }]);

    expect(
      createTurnTranslator().update({ sessionUpdate: 'tool_call', toolCallId: 'x', title: 'x', name: 'mcp_opencode_skill' }),
    ).toHaveLength(1);
  });

  it('tells whether one of agy’s own tool calls still waits for its result', () => {
    const translator = createTurnTranslator();

    expect(translator.unsettled()).toBe(false);

    translator.update({ sessionUpdate: 'tool_call', toolCallId: 'r1', title: 'Read', kind: 'read', status: 'in_progress' });

    expect(translator.unsettled()).toBe(true);

    translator.update({ sessionUpdate: 'tool_call_update', toolCallId: 'r1', status: 'completed' });

    expect(translator.unsettled()).toBe(false);
  });

  it('streams a bridged call as a tool call OpenCode runs, and parks the model call with tool-calls', () => {
    const translator = createTurnTranslator();

    translator.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Loading' } });

    expect(translator.bridgeCall('opencode-1', 'skill', '{"name":"tdd"}')).toEqual([
      { type: 'text-end', id: 'text-1' },
      { type: 'tool-call', toolCallId: 'opencode-1', toolName: 'skill', input: '{"name":"tdd"}' },
    ]);

    expect(translator.park()).toEqual([
      {
        type: 'finish',
        finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
        usage: {
          inputTokens: { total: 0, noCache: 0, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: undefined, text: undefined, reasoning: undefined },
        },
      },
    ]);

    translator.update({ sessionUpdate: 'usage_update', used: 500, size: 1_000 });

    expect(translator.park().at(-1)).toMatchObject({ usage: { inputTokens: { total: 500, noCache: 500 } } });
  });

  it('names where the turn ends in agy’s conversation on its last finish only', () => {
    const translator = createTurnTranslator(undefined, 'agy-1');

    // agy 1.5.28 sends `messageId`, which the SDK's stable types leave out.
    const thought = {
      sessionUpdate: 'agent_thought_chunk' as const,
      messageId: 'step-1',
      content: { type: 'text' as const, text: 'Hm' },
    };
    const answer = {
      sessionUpdate: 'agent_message_chunk' as const,
      messageId: 'step-3',
      content: { type: 'text' as const, text: 'Hi' },
    };
    const blank = {
      sessionUpdate: 'agent_message_chunk' as const,
      messageId: '',
      content: { type: 'text' as const, text: '!' },
    };

    translator.update(thought);

    expect(translator.park().at(-1)).not.toHaveProperty('providerMetadata');

    translator.update(answer);
    translator.update(blank);

    expect(translator.finish({ stopReason: 'end_turn' }).at(-1)).toMatchObject({
      providerMetadata: { antigravity: { sessionId: 'agy-1', messageId: 'step-3' } },
    });

    const unnamed = createTurnTranslator();

    unnamed.update(answer);

    expect(unnamed.finish({ stopReason: 'end_turn' }).at(-1)).not.toHaveProperty('providerMetadata');

    const silent = createTurnTranslator(undefined, 'agy-1');

    silent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old agy' } });

    expect(silent.finish({ stopReason: 'end_turn' }).at(-1)).not.toHaveProperty('providerMetadata');
  });
});
