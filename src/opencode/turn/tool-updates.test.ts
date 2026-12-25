import { describe, expect, it } from 'vite-plus/test';

import { createTurnTranslator } from './turn.ts';

describe('partial ACP tool updates', () => {
  it('keeps the latest diff and command result by ID until their terminal statuses arrive', () => {
    const turn = createTurnTranslator();

    turn.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'edit',
      name: 'edit_file',
      title: 'Edit',
      rawInput: { Path: '/a', Target: 'a', Replacement: 'b' },
      content: [{ type: 'content', content: { type: 'text', text: 'pending' } }],
    });
    turn.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'cmd',
      name: 'run_command',
      title: 'Test',
      rawInput: { CommandLine: 'test' },
      rawOutput: { exit_code: 0, output: 'pending' },
    });

    const progress = [
      ...turn.update({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'cmd',
        status: 'in_progress',
        rawOutput: { exit_code: 7, output: 'failed' },
      }),
      ...turn.update({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'edit',
        status: 'in_progress',
        content: [{ type: 'diff', path: '/a', oldText: 'a\n', newText: 'b\n' }],
      }),
    ];

    const results = [
      ...turn.update({ sessionUpdate: 'tool_call_update', toolCallId: 'cmd', status: 'failed' }),
      ...turn.update({ sessionUpdate: 'tool_call_update', toolCallId: 'edit', status: 'completed' }),
      ...turn.update({ sessionUpdate: 'tool_call_update', toolCallId: 'edit', status: 'completed' }),
    ];

    expect(progress).toEqual([]);
    expect(results).toMatchObject([
      {
        toolCallId: 'cmd',
        toolName: 'shell',
        result: { type: 'error', value: 'Command exited with code 7.\n\nfailed' },
        providerMetadata: { antigravity: { exit: 7 } },
      },
      {
        toolCallId: 'edit',
        toolName: 'antigravity.edit',
        result: { type: 'text', value: '--- /a\n+++ /a\n@@ -1,1 +1,1 @@\n-a\n+b\n' },
      },
    ]);
    expect(turn.unsettled()).toBe(false);
  });

  it('replaces content with an empty array without dropping raw output from the initial call', () => {
    const turn = createTurnTranslator();

    turn.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'r',
      title: 'Read',
      name: 'read_file',
      rawInput: { Path: '/a' },
      rawOutput: 'file contents',
      content: [{ type: 'content', content: { type: 'text', text: 'reading' } }],
    });

    const results = turn.update({ sessionUpdate: 'tool_call_update', toolCallId: 'r', content: [], status: 'completed' });

    expect(results).toMatchObject([{ result: { type: 'text', value: 'file contents' } }]);
  });

  it('reports an interrupted turn even when a pending call had preview content', () => {
    const turn = createTurnTranslator();

    turn.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'r',
      title: 'Read',
      content: [{ type: 'content', content: { type: 'text', text: 'reading' } }],
    });

    const [result] = turn.finish({ stopReason: 'cancelled' });

    expect(result).toMatchObject({ isError: true, result: { output: 'Not finished: the turn ended (cancelled).' } });
  });

  it('shows the handover to OpenCode even when agy already sent the question', () => {
    const turn = createTurnTranslator();

    turn.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'ask',
      title: 'Ask',
      name: 'ask_question',
      content: [{ type: 'content', content: { type: 'text', text: 'Which file?' } }],
    });

    const [result] = turn.handOver('ask');

    expect(result).toMatchObject({ isError: false, result: { output: 'Asked in OpenCode: the answer follows there.' } });
  });
});
