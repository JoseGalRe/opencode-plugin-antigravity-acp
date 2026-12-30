import { describe, expect, it } from 'vite-plus/test';

import { createTurnTranslator } from '../turn/turn.ts';

describe('agy tools in the OpenCode stream', () => {
  it('keeps a shell call provider-executed and pairs its unnamed update with the same name and ID', () => {
    const turn = createTurnTranslator();

    const call = turn.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'ls',
      name: 'run_command',
      title: 'Run ls',
      kind: 'execute',
      rawInput: { CommandLine: 'ls', toolSummary: 'List files', WaitMsBeforeAsync: 500 },
      status: 'in_progress',
    });

    const result = turn.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'ls',
      status: 'completed',
      rawOutput: { exit_code: 0, output: 'Command exited with code 0.\n\nCommand output:\n  src\r\n' },
    });

    expect(call).toMatchObject([{ toolName: 'shell', toolCallId: 'ls', providerExecuted: true }]);
    expect(call[0]?.type === 'tool-call' && JSON.parse(call[0].input)).toMatchObject({
      command: 'ls',
      description: 'List files',
    });

    expect(result).toMatchObject([
      { toolName: 'shell', toolCallId: 'ls', result: { type: 'text', value: '  src\r\n' }, isError: false },
    ]);
    expect(turn.finish({ stopReason: 'end_turn' }).map((part) => part.type)).toEqual(['finish']);
  });

  it('keeps the nonzero exit visible on a completed command', () => {
    const parts = createTurnTranslator().update({
      sessionUpdate: 'tool_call',
      toolCallId: 'c',
      name: 'run_command',
      title: 'Test',
      rawInput: { CommandLine: 'exit 7' },
      status: 'completed',
      rawOutput: { exit_code: 7, output: 'Command exited with code 7.\n\nNo output from the command.' },
    });

    expect(parts[1]).toMatchObject({ isError: false, result: { type: 'text', value: 'Command exited with code 7.' } });
  });

  it('emits one call and one result when agy repeats the full call with a terminal status', () => {
    const turn = createTurnTranslator();

    const call = {
      sessionUpdate: 'tool_call',
      toolCallId: 'read',
      name: 'read_file',
      title: 'Read',
      rawInput: { Path: '/a', StartLine: 8, ByteOffset: 30 },
    } as const;

    const parts = [
      ...turn.update({ ...call, status: 'in_progress' }),
      ...turn.update({ ...call, status: 'completed', rawOutput: 'text' }),
    ];

    expect(parts).toMatchObject([
      { type: 'tool-call', toolName: 'antigravity.read', providerExecuted: true },
      { type: 'tool-result', toolName: 'antigravity.read', result: { type: 'text', value: 'text' } },
    ]);
    expect(parts[0]?.type === 'tool-call' && JSON.parse(parts[0].input)).toEqual({ path: '/a', offset: 8, ByteOffset: 30 });
  });

  it('pairs a skill read with its text result under the skill display name', () => {
    const turn = createTurnTranslator();

    const parts = [
      ...turn.update({
        sessionUpdate: 'tool_call',
        toolCallId: 'skill-read',
        name: 'read_file',
        title: 'Read SKILL.md',
        rawInput: { Path: '/home/user/.agents/skills/pr/SKILL.md' },
        status: 'in_progress',
      }),
      ...turn.update({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'skill-read',
        status: 'completed',
        rawOutput: '# PR skill instructions',
      }),
    ];

    expect(parts).toMatchObject([
      { type: 'tool-call', toolName: 'antigravity.skill', toolCallId: 'skill-read', providerExecuted: true },
      {
        type: 'tool-result',
        toolName: 'antigravity.skill',
        toolCallId: 'skill-read',
        result: { type: 'text', value: '# PR skill instructions' },
        isError: false,
      },
    ]);
    expect(parts[0]?.type === 'tool-call' && JSON.parse(parts[0].input)).toEqual({
      id: 'pr',
      name: 'pr',
      path: '/home/user/.agents/skills/pr/SKILL.md',
    });
  });

  it('leaves a daemon with agy and settles its row only once across a bridge handoff', () => {
    const turn = createTurnTranslator();

    turn.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'daemon',
      name: 'run_command',
      title: 'Server',
      rawInput: { CommandLine: 'pnpm dev', IsDaemon: true },
      status: 'in_progress',
      content: [{ type: 'terminal', terminalId: 'server' }],
    });

    const released = turn.release();

    expect(released).toMatchObject([
      {
        toolName: 'shell',
        toolCallId: 'daemon',
        result: { type: 'text', value: expect.stringContaining('Still running') },
        isError: false,
      },
    ]);
    expect(turn.update({ sessionUpdate: 'tool_call_update', toolCallId: 'daemon', status: 'completed' })).toEqual([]);
  });

  it.each([
    [0, 'The tool’s output was truncated.', 'The tool’s output was truncated.'],
    [1, 'failed', 'Command exited with code 1.\n\nfailed'],
    [2, 'Command exited with code 2.\n\nCommand output:\nerr', 'Command exited with code 2.\n\nerr'],
    [3, 'Duration: 5s\nCommand exited with code 3.', 'Duration: 5s\nCommand exited with code 3.'],
  ] as const)('preserves the exit and output for code %i', (exit, output, value) => {
    const parts = createTurnTranslator().update({
      sessionUpdate: 'tool_call',
      toolCallId: 'c',
      name: 'run_command',
      title: 'Test',
      rawInput: { CommandLine: 'test' },
      status: 'completed',
      rawOutput: { exit_code: exit, output },
    });

    expect(parts[1]).toMatchObject({ result: { type: 'text', value }, providerMetadata: { antigravity: { exit } } });
  });

  it('keeps the refusal and agy error together in a failed shell result', () => {
    const turn = createTurnTranslator();

    turn.refuse('denied', 'Blocked');

    const parts = turn.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'denied',
      name: 'run_command',
      rawInput: { CommandLine: 'pwd' },
      status: 'failed',
      rawOutput: 'user denied',
    });

    expect(parts[1]).toMatchObject({
      toolName: 'shell',
      isError: true,
      result: { type: 'error', value: 'OpenCode refused this call: Blocked\n\nuser denied' },
    });
  });

  it.each([
    ['read_file', { Path: '/a' }, 'antigravity.read', { path: '/a' }],
    ['read_file', { Path: '/a', EndLine: 4 }, 'antigravity.read', { path: '/a', limit: 4 }],
    ['read_file', { Path: '/a', StartLine: 3, EndLine: 6 }, 'antigravity.read', { path: '/a', offset: 3, limit: 4 }],
    ['read_file', { Path: '/a', StartLine: 8, EndLine: 8 }, 'antigravity.read', { path: '/a', offset: 8, limit: 1 }],
    [
      'read_file',
      { Path: '/home/user/.agents/skills/git-master/SKILL.md' },
      'antigravity.skill',
      { id: 'git-master', name: 'git-master', path: '/home/user/.agents/skills/git-master/SKILL.md' },
    ],
    [
      'read_file',
      { Path: 'C:\\Users\\user\\.agents\\skills\\pr\\skill.md' },
      'antigravity.skill',
      { id: 'pr', name: 'pr', path: 'C:\\Users\\user\\.agents\\skills\\pr\\skill.md' },
    ],
    [
      'read_file',
      { Path: 'skills/review/SKILL.md' },
      'antigravity.skill',
      { id: 'review', name: 'review', path: 'skills/review/SKILL.md' },
    ],
    [
      'read_file',
      { Path: '/home/user/.agents/skills/pr/SKILL.md', StartLine: 1, EndLine: 20 },
      'antigravity.read',
      { path: '/home/user/.agents/skills/pr/SKILL.md', offset: 1, limit: 20 },
    ],
    [
      'read_file',
      { Path: '/home/user/.agents/skills/pr/SKILL.md', ByteOffset: 100 },
      'antigravity.read',
      { path: '/home/user/.agents/skills/pr/SKILL.md', ByteOffset: 100 },
    ],
    [
      'read_file',
      { Path: '/home/user/.agents/skills/pr/reference.md' },
      'antigravity.read',
      { path: '/home/user/.agents/skills/pr/reference.md' },
    ],
    [
      'read_file',
      { Path: '/home/user/.agents/skills/   /SKILL.md' },
      'antigravity.read',
      { path: '/home/user/.agents/skills/   /SKILL.md' },
    ],
    [
      'read_file',
      { Path: 'https://example.invalid/skills/pr/SKILL.md' },
      'antigravity.read',
      { path: 'https://example.invalid/skills/pr/SKILL.md' },
    ],
    ['write_file', { Path: '/a', Content: 'a\nb\n' }, 'write', { path: '/a', content: 'a\nb\n' }],
    [
      'edit_file',
      { Path: '/a', Target: 'a', Replacement: '' },
      'antigravity.edit',
      { path: '/a', oldString: 'a', newString: '' },
    ],
    [
      'edit_file',
      {
        Path: '/a',
        Edits: [
          { Target: 'a', Replacement: 'b' },
          { Target: 'c', Replacement: 'd' },
        ],
      },
      'antigravity.edit',
      {
        path: '/a',
        edits: [
          { oldString: 'a', newString: 'b' },
          { oldString: 'c', newString: 'd' },
        ],
      },
    ],
    [
      'update_steps',
      {
        steps: [
          { title: 'Plan', status: 'done' },
          { title: 'Test', status: 'in_progress' },
        ],
      },
      'todowrite',
      {
        todos: [
          { content: 'Plan', status: 'completed' },
          { content: 'Test', status: 'in_progress' },
        ],
      },
    ],
  ] as const)('presents %s with native arguments', (name, rawInput, toolName, expected) => {
    const [call] = createTurnTranslator().update({ sessionUpdate: 'tool_call', toolCallId: 'a', title: name, name, rawInput });

    expect(call).toMatchObject({ toolName, providerExecuted: true });
    expect(call?.type === 'tool-call' && JSON.parse(call.input)).toMatchObject(expected);
  });

  it('shows the changes agy actually reported without copying unchanged lines into the result', () => {
    const parts = createTurnTranslator().update({
      sessionUpdate: 'tool_call',
      toolCallId: 'edit',
      name: 'edit_file',
      title: 'Edit',
      rawInput: { Path: '/a', Target: 'a', Replacement: 'b' },
      status: 'completed',
      content: [{ type: 'diff', path: '/a', oldText: 'before\na\nafter\n', newText: 'before\nb\nafter\n' }],
    });

    expect(parts[1]).toMatchObject({
      toolName: 'antigravity.edit',
      result: { type: 'text', value: '--- /a\n+++ /a\n@@ -2,1 +2,1 @@\n-a\n+b\n' },
    });
  });

  it('falls back to the path when a patch would be too expensive', () => {
    const parts = createTurnTranslator().update({
      sessionUpdate: 'tool_call',
      toolCallId: 'edit',
      name: 'edit_file',
      title: 'Edit',
      rawInput: { Path: '/a', Target: 'a', Replacement: 'b' },
      status: 'completed',
      content: [
        { type: 'diff', path: '/a', oldText: 'a\n'.repeat(300), newText: 'b\n'.repeat(300) },
        { type: 'diff', path: '/b', oldText: 'a'.repeat(256_001), newText: 'b' },
      ],
    });

    expect(parts[1]).toMatchObject({ result: { type: 'text', value: 'Edited /a\n\nEdited /b' } });
  });

  it.each([
    ['run_command', { CommandLine: 1 }],
    ['write_file', { Path: '/a' }],
    ['edit_file', { Path: '/a', Edits: [] }],
    ['edit_file', { Path: '/a', Target: 'a' }],
    ['read_file', { Path: false }],
    ['read_file', { Path: '/a', StartLine: 8, EndLine: 3, ByteOffset: 30 }],
    ['update_steps', { steps: [{ title: 'A', status: 'unknown' }] }],
    ['manage_task', { Action: 'view', TaskId: 'abc' }],
  ] as const)('preserves unrecognized %s calls', (name, rawInput) => {
    const [call] = createTurnTranslator().update({ sessionUpdate: 'tool_call', toolCallId: 'x', title: name, name, rawInput });

    expect(call).toMatchObject({ toolName: name, providerExecuted: true });
    expect(call?.type === 'tool-call' && JSON.parse(call.input)).toMatchObject(rawInput);
  });
});
