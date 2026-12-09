import { describe, expect, it } from 'vite-plus/test';

import { forksWholeConversation, parseSessionMapping, rememberSession } from './sessions.ts';
import { MAX_SAVED_SESSIONS } from './sessions.types.ts';

describe('session mapping', () => {
  it('parses valid mappings and ignores invalid values', () => {
    expect([...parseSessionMapping(undefined)]).toEqual([]);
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
