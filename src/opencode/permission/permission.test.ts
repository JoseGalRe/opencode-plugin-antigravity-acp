import { describe, expect, it } from 'vite-plus/test';

import { answerPermission, permissionCheckFor, refusalReason } from './permission.ts';

import type { PermissionOption } from '@agentclientprotocol/sdk';

const OPTIONS: PermissionOption[] = [
  { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'once', name: 'Allow', kind: 'allow_once' },
  { optionId: 'no', name: 'Deny', kind: 'reject_once' },
];

describe('permissionCheckFor', () => {
  it('checks commands against OpenCode’s shell rules, by command line', () => {
    expect(
      permissionCheckFor({
        sessionId: 's1',
        toolCall: { toolCallId: 't1', title: 'Run tests', kind: 'execute', rawInput: { command: 'npm test' } },
        options: OPTIONS,
      }),
    ).toEqual({ action: 'shell', resources: ['npm test'], metadata: { title: 'Run tests', kind: 'execute' } });
  });

  it('checks edits against OpenCode’s edit rules, by path', () => {
    expect(
      permissionCheckFor({
        sessionId: 's1',
        toolCall: { toolCallId: 't1', title: 'Delete a.txt', kind: 'delete', locations: [{ path: '/repo/a.txt' }] },
        options: OPTIONS,
      }),
    ).toMatchObject({ action: 'edit', resources: ['/repo/a.txt'] });
  });

  it('uses the antigravity action and the title for tools OpenCode has no action for', () => {
    expect(
      permissionCheckFor({ sessionId: 's1', toolCall: { toolCallId: 't1', title: 'Switch to plan mode' }, options: OPTIONS }),
    ).toMatchObject({ action: 'antigravity', resources: ['Switch to plan mode'], metadata: { kind: 'other' } });
  });

  it('falls back to kind, path, url and title when fields are missing or non-string', () => {
    expect(permissionCheckFor({ sessionId: 's1', toolCall: { toolCallId: 't1', kind: 'execute' }, options: OPTIONS })).toEqual({
      action: 'shell',
      resources: ['execute'],
      metadata: { title: 'execute', kind: 'execute' },
    });

    expect(
      permissionCheckFor({
        sessionId: 's1',
        toolCall: { toolCallId: 't2', kind: 'read', rawInput: { path: '/repo/a.txt' } },
        options: OPTIONS,
      }),
    ).toMatchObject({ action: 'read', resources: ['/repo/a.txt'] });

    expect(
      permissionCheckFor({
        sessionId: 's1',
        toolCall: { toolCallId: 't3', kind: 'fetch', rawInput: { path: '', url: 'https://example.com' } },
        options: OPTIONS,
      }),
    ).toMatchObject({ action: 'webfetch', resources: ['https://example.com'] });

    expect(
      permissionCheckFor({
        sessionId: 's1',
        toolCall: { toolCallId: 't4', kind: 'read', title: 'Read file', rawInput: { path: 123 } },
        options: OPTIONS,
      }),
    ).toMatchObject({ action: 'read', resources: ['Read file'] });
  });
});

describe('answerPermission', () => {
  it('never turns a decision for one call into a saved permission', () => {
    const persistent: PermissionOption[] = [
      { optionId: 'allow', name: 'Always allow', kind: 'allow_always' },
      { optionId: 'deny', name: 'Always deny', kind: 'reject_always' },
    ];

    expect(answerPermission(persistent, true)).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(answerPermission(persistent, false)).toEqual({ outcome: { outcome: 'cancelled' } });
  });

  it('answers with a one-time option, so OpenCode keeps the "always" decisions', () => {
    expect(answerPermission(OPTIONS, true)).toEqual({ outcome: { outcome: 'selected', optionId: 'once' } });
    expect(answerPermission(OPTIONS, false)).toEqual({ outcome: { outcome: 'selected', optionId: 'no' } });
  });

  it('cancels when agy offered no option of that kind', () => {
    expect(answerPermission([{ optionId: 'once', name: 'Allow', kind: 'allow_once' }], false)).toEqual({
      outcome: { outcome: 'cancelled' },
    });
  });
});

describe('refusalReason', () => {
  it('reports what OpenCode said, its tag when it said nothing, or a fixed text', () => {
    expect(refusalReason(new Error('Permission shell needs approval, and nobody is present to give it'))).toBe(
      'Permission shell needs approval, and nobody is present to give it',
    );

    expect(refusalReason(Object.assign(new Error(''), { _tag: 'Permission.DeclinedError' }))).toBe('Permission.DeclinedError');
    expect(refusalReason({ _tag: '' })).toBe('OpenCode gave no reason.');
    expect(refusalReason(null)).toBe('OpenCode gave no reason.');
    expect(refusalReason('denied')).toBe('OpenCode gave no reason.');
  });
});
