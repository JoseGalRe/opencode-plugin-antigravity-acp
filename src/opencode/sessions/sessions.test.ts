// cspell: words AQID BAUG

import { describe, expect, it } from 'vite-plus/test';

import {
  forkPoint,
  forksWholeConversation,
  heldFilesOf,
  parseSessionMapping,
  pendingInputOf,
  pendingToolResultsOf,
  rememberSession,
} from './sessions.ts';
import { MAX_SAVED_SESSIONS } from './sessions.types.ts';

describe('session mapping', () => {
  it('parses valid mappings and ignores invalid values', () => {
    const cut = { sessionId: 'agy-1', messageId: 'step-1' };

    expect([...parseSessionMapping(undefined)]).toEqual([]);
    expect([...parseSessionMapping({ kept: cut, unsafe: { sessionId: 'agy-2' } })]).toEqual([['kept', cut]]);
    expect([...parseSessionMapping('invalid')]).toEqual([]);
    expect([...parseSessionMapping(['a', 'b'])]).toEqual([]);
    expect([...parseSessionMapping({ 'ses_1': 'agy-1', 'ses_2': '', 'ses_3': 42, '': 'agy-x' })]).toEqual([['ses_1', 'agy-1']]);
  });

  it('tracks changes, updates recency and caps the saved count', () => {
    const sessions = new Map<string, string>();

    expect(rememberSession(sessions, 'ses_a', 'agy-a')).toBe(true);
    expect(rememberSession(sessions, 'ses_a', 'agy-a')).toBe(false);
    expect(rememberSession(sessions, 'ses_a', 'agy-a2')).toBe(true);

    for (let index = 0; index < MAX_SAVED_SESSIONS; index += 1) {
      rememberSession(sessions, `ses_${index}`, `agy-${index}`);
    }

    expect(sessions.size).toBe(MAX_SAVED_SESSIONS);
    expect(sessions.has('ses_a')).toBe(false);
    expect(Object.fromEntries(sessions)).toMatchObject({
      ses_0: 'agy-0',
      [`ses_${MAX_SAVED_SESSIONS - 1}`]: `agy-${MAX_SAVED_SESSIONS - 1}`,
    });
  });
});

describe('forksWholeConversation', () => {
  const messages = [
    { id: 'm1', type: 'user' },
    { id: 'm2', type: 'assistant' },
    { id: 'm3', type: 'user' },
    { id: 'm4', type: 'assistant' },
    { id: 'm5', type: 'idle' },
  ];

  it('is true when no turn of the parent comes after the cut', () => {
    expect(forksWholeConversation(messages, { type: 'through', messageID: 'm4' })).toBe(true);
    expect(forksWholeConversation(messages, { type: 'through', messageID: 'm5' })).toBe(true);
    expect(forksWholeConversation(messages, { type: 'before', messageID: 'm5' })).toBe(true);
  });

  it('is false when turns were left out or the cut is unknown', () => {
    expect(forksWholeConversation(messages, { type: 'through', messageID: 'm2' })).toBe(false);
    expect(forksWholeConversation(messages, { type: 'before', messageID: 'm4' })).toBe(false);
    expect(forksWholeConversation(messages, { type: 'through', messageID: 'gone' })).toBe(false);
  });
});

describe('forkPoint', () => {
  const messages = [
    { id: 'u1', type: 'user' },
    { id: 'a1', type: 'assistant', native: { sessionId: 'agy-1', messageId: 'step-1' } },
    { id: 's1', type: 'model-switched' },
    { id: 'u2', type: 'user' },
    { id: 'a2', type: 'assistant', native: { other: true } },
    { id: 'u3', type: 'user' },
    { id: 'a3a', type: 'assistant' },
    { id: 'a3', type: 'assistant', native: { sessionId: 'agy-1', messageId: 'step-5' } },
    { id: 'u4', type: 'user' },
  ];

  it('cuts after the last agy turn kept when the cut falls between turns', () => {
    expect(forkPoint(messages, { type: 'through', messageID: 'a1' })).toEqual({ sessionId: 'agy-1', messageId: 'step-1' });
    expect(forkPoint(messages, { type: 'before', messageID: 'u2' })).toEqual({ sessionId: 'agy-1', messageId: 'step-1' });

    // Another provider's answer is not in agy's conversation: the cut goes after the agy turn before it.
    expect(forkPoint(messages, { type: 'before', messageID: 'u3' })).toEqual({ sessionId: 'agy-1', messageId: 'step-1' });
    expect(forkPoint(messages, { type: 'through', messageID: 'a3' })).toEqual({ sessionId: 'agy-1', messageId: 'step-5' });
  });

  it('gives none when the cut splits a turn, keeps no agy turn, takes everything, or is unknown', () => {
    expect(forkPoint(messages, { type: 'through', messageID: 'a3a' })).toBeUndefined();
    expect(forkPoint(messages, { type: 'through', messageID: 'u3' })).toBeUndefined();
    expect(forkPoint(messages, { type: 'before', messageID: 'u1' })).toBeUndefined();
    expect(forkPoint(messages, { type: 'through', messageID: 'u4' })).toBeUndefined();
    expect(forkPoint(messages, { type: 'through', messageID: 'gone' })).toBeUndefined();
    expect(
      forkPoint(
        [
          { id: 'a', type: 'assistant', native: null },
          { id: 'u', type: 'user' },
        ],
        { type: 'through', messageID: 'a' },
      ),
    ).toBeUndefined();
    expect(
      forkPoint(
        [
          { id: 'a', type: 'assistant', native: { sessionId: '', messageId: 'step-1' } },
          { id: 'u', type: 'user' },
        ],
        {
          type: 'through',
          messageID: 'a',
        },
      ),
    ).toBeUndefined();
  });
});

describe('heldFilesOf', () => {
  it('takes the named audio and video of the last user message, inline or read from a path', () => {
    const inline = { type: 'inline' };

    const messages = [
      { type: 'user', files: [{ data: 'T0xE', mime: 'audio/wav', name: 'old.wav', source: inline }] },
      { type: 'assistant' },
      {
        type: 'user',
        files: [
          { data: 'AQID', mime: 'audio/wav', name: 'note.wav', source: inline },
          { data: 'BAUG', mime: 'video/mp4', name: 'clip.mp4', source: inline },
          { data: 'AQID', mime: 'image/png', name: 'shot.png', source: inline },
          { data: 'AQID', mime: 'audio/mpeg', source: inline },
          { data: '', mime: 'video/webm', name: 'empty.webm', source: inline },
          { data: 'BwgJ', mime: 'video/mp4', name: 'far.mp4', source: { type: 'uri' } },
        ],
      },
      { type: 'idle' },
    ];

    expect(heldFilesOf(messages)).toEqual([
      { filename: 'note.wav', mediaType: 'audio/wav', data: 'AQID' },
      { filename: 'clip.mp4', mediaType: 'video/mp4', data: 'BAUG' },
      { filename: 'far.mp4', mediaType: 'video/mp4', data: 'BwgJ' },
    ]);

    expect(heldFilesOf([{ type: 'user' }])).toEqual([]);
    expect(heldFilesOf([{ type: 'assistant' }])).toEqual([]);
  });
});

describe('pendingInputOf', () => {
  it('recovers only the interactive input when a compaction also covers automation prompts', () => {
    const messages = [
      { type: 'synthetic', text: 'scheduled task', metadata: { source: 'automation' } },
      { type: 'user', text: 'review this change' },
      { type: 'synthetic', text: 'event task', metadata: { automation: { id: 'aut_1' } } },
    ];

    expect(pendingInputOf(messages)).toEqual({
      role: 'user',
      content: [{ type: 'text', text: 'review this change' }],
    });
  });

  it('joins the user input after the last assistant message, in order, with its files', () => {
    const inline = { type: 'inline' };

    const messages = [
      { type: 'user', text: 'answered' },
      { type: 'assistant' },
      { type: 'synthetic', text: '> a quote' },
      { type: 'user', text: '', files: [{ data: 'AQID', mime: 'image/png', name: 'shot.png', source: inline }] },
      { type: 'idle' },
      { type: 'user', text: 'o?', files: [{ data: 'BAUG', mime: 'application/pdf', source: { type: 'uri' } }] },
      { type: 'skill', text: 'Skill text' },
      { type: 'compaction' },
    ];

    expect(pendingInputOf(messages)).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: '> a quote' },
        { type: 'file', data: 'AQID', mediaType: 'image/png', filename: 'shot.png' },
        { type: 'text', text: 'o?' },
        { type: 'file', data: 'BAUG', mediaType: 'application/pdf' },
        { type: 'text', text: 'Skill text' },
      ],
    });
  });

  it('puts attached skill instructions before the user text, including a skill-only prompt', () => {
    const skills = [{ text: 'Review the diff.' }, {}, { text: 'Check the tests.' }];

    expect(pendingInputOf([{ type: 'user', skills, text: 'Start.' }])?.content).toEqual([
      { type: 'text', text: 'Review the diff.' },
      { type: 'text', text: 'Check the tests.' },
      { type: 'text', text: 'Start.' },
    ]);
    expect(pendingInputOf([{ type: 'user', skills, text: '' }])?.content).toHaveLength(2);
  });

  it('does not turn an automatic continuation or a skill activation into user input', () => {
    expect(
      pendingInputOf([
        { type: 'user', text: 'answered' },
        { type: 'assistant' },
        { type: 'synthetic', text: 'Continue after output limit' },
        { type: 'skill', text: 'Instructions' },
        { type: 'user', text: '' },
      ]),
    ).toBeUndefined();
  });

  it('finds nothing when the last assistant message ends the session, or nothing was written', () => {
    expect(pendingInputOf([{ type: 'user', text: 'hi' }, { type: 'assistant' }, { type: 'idle' }])).toBeUndefined();
    expect(pendingInputOf([{ type: 'user', text: '' }])).toBeUndefined();
    expect(pendingInputOf([])).toBeUndefined();
  });
});

describe('pendingToolResultsOf', () => {
  it('recovers settled bridged tool results from the last assistant message and skips everything else', () => {
    const awaited = new Set(['opencode-ok', 'opencode-err', 'opencode-running', 'agy-own']);

    const messages = [
      {
        type: 'assistant',
        content: [
          {
            type: 'tool' as const,
            id: 'opencode-ok',
            executed: false,
            state: { status: 'completed' as const, content: [{ type: 'text' as const, text: 'old' }] },
          },
        ],
      },
      {
        type: 'assistant',
        content: [
          { type: 'reasoning' as const },
          { type: 'text' as const },
          {
            type: 'tool' as const,
            id: 'agy-own',
            executed: true,
            state: { status: 'completed' as const, content: [{ type: 'text' as const, text: 'skip' }] },
          },
          {
            type: 'tool' as const,
            id: 'opencode-other',
            executed: false,
            state: { status: 'completed' as const, content: [{ type: 'text' as const, text: 'skip' }] },
          },
          {
            type: 'tool' as const,
            id: 'opencode-running',
            executed: false,
            state: { status: 'running' as const },
          },
          {
            type: 'tool' as const,
            id: 'opencode-ok',
            executed: false,
            state: { status: 'completed' as const, content: [{ type: 'text' as const, text: '42' }] },
          },
          {
            type: 'tool' as const,
            id: 'opencode-err',
            executed: false,
            state: {
              status: 'error' as const,
              error: { type: 'tool.execution', message: 'failed' },
              content: [{ type: 'text' as const, text: 'trace' }],
            },
          },
        ],
      },
    ];

    expect(pendingToolResultsOf(messages, (id) => awaited.has(id))).toEqual([
      { toolCallId: 'opencode-ok', result: { content: [{ type: 'text', text: '42' }] } },
      {
        toolCallId: 'opencode-err',
        result: {
          content: [
            { type: 'text', text: 'failed' },
            { type: 'text', text: 'trace' },
          ],
          isError: true,
        },
      },
    ]);

    expect(pendingToolResultsOf([{ type: 'user', text: 'hi' }], () => true)).toEqual([]);
  });
});
