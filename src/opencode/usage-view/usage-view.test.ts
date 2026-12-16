import { describe, expect, it } from 'vite-plus/test';

import {
  formatUsageError,
  isUsageSnapshot,
  readSidebarMode,
  toggleSidebarMode,
  usageRows,
  usedProvider,
} from './usage-view.ts';

import type { UsageSnapshot } from '../usage/usage.types.ts';

const NOW = Date.parse('2026-12-09T12:00:00Z');

describe('usageRows', () => {
  it('shows context and cumulative tokens separately from the account quota', () => {
    const snapshot = { readAt: NOW, groups: [], session: { used: 200, size: 1000, total: 4321 } };

    expect(isUsageSnapshot(snapshot)).toBe(true);
    expect(isUsageSnapshot({ ...snapshot, session: null })).toBe(false);
    expect(usageRows(snapshot, NOW)).toMatchObject([
      { category: 'Session', description: '200 / 1000 tokens', detail: '20% · 4321 total' },
    ]);
  });

  it('lists the Gemini windows first and the other groups as Others, with when each resets', () => {
    const snapshot: UsageSnapshot = {
      readAt: NOW,
      groups: [
        {
          name: 'Claude and GPT models',
          buckets: [
            { id: '3p-weekly', name: 'Weekly', window: 'weekly', remaining: 1 },
            { id: '3p-5h', name: '5h', window: '5h', remaining: 0.5, resetsAt: '2026-12-09T12:30:00Z' },
          ],
        },
        {
          name: 'Gemini Models',
          buckets: [
            { id: 'gemini-weekly', name: 'Weekly', window: 'weekly', remaining: 0.6, resetsAt: '2026-12-13T14:00:00Z' },
            { id: 'gemini-5h', name: '5h', window: '5h', remaining: 0.875, resetsAt: '2026-12-09T15:12:00Z' },
          ],
        },
        {
          name: 'Third group',
          buckets: [{ id: 'x-5h', name: '5h', window: '5h', remaining: 2, resetsAt: '2026-12-09T11:00:00Z' }],
        },
        {
          name: 'Daily only',
          buckets: [{ id: 'd-1d', name: 'Daily', window: 'daily', remaining: 0 }],
        },
      ],
    };

    expect(usageRows(snapshot, NOW)).toEqual([
      {
        category: 'Gemini models',
        title: '5h    ',
        description: '12.5% used',
        footer: 'resets in 3h 12m',
        value: 0,
        label: 'Gemini 5h',
        detail: '12.5% · 3h 12m',
      },
      {
        category: 'Gemini models',
        title: 'weekly',
        description: '40% used',
        footer: 'resets in 4d 2h',
        value: 1,
        label: 'Gemini weekly',
        detail: '40% · 4d 2h',
      },
      {
        category: 'Others',
        title: '5h    ',
        description: '50% used',
        footer: 'resets in 30m',
        value: 2,
        label: 'Others 5h',
        detail: '50% · 30m',
      },
      {
        category: 'Others',
        title: 'weekly',
        description: '0% used',
        footer: 'not used yet',
        value: 3,
        label: 'Others weekly',
        detail: '0%',
      },
      {
        category: 'Third group',
        title: '5h    ',
        description: '0% used',
        footer: 'not used yet',
        value: 4,
        label: 'Third group 5h',
        detail: '0%',
      },
    ]);
  });

  it('shows a window whose share agy does not know as unavailable, not as used up', () => {
    const snapshot: UsageSnapshot = {
      readAt: NOW,
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            { id: 'gemini-5h', name: '5h', window: '5h' },
            { id: 'gemini-weekly', name: 'Weekly', window: 'weekly', resetsAt: '2026-12-10T12:00:00Z' },
          ],
        },
      ],
    };

    expect(usageRows(snapshot, NOW)).toMatchObject([
      { description: 'quota info unavailable', footer: 'no reset time', detail: 'unavailable' },
      { description: 'quota info unavailable', footer: 'resets in 1d 0h', detail: 'unavailable · 1d 0h' },
    ]);
  });

  it('has no rows when agy reported no quota', () => {
    expect(usageRows({ readAt: NOW, groups: [] }, NOW)).toEqual([]);
  });
});

describe('isUsageSnapshot', () => {
  it('accepts a snapshot and rejects any other shape', () => {
    const bucket = { id: 'gemini-5h', name: '5h', window: '5h', remaining: 1 };

    expect(isUsageSnapshot({ readAt: NOW, groups: [{ name: 'Gemini', buckets: [bucket] }] })).toBe(true);
    expect(isUsageSnapshot({ readAt: NOW, groups: [{ name: 'G', buckets: [{ ...bucket, resetsAt: 'soon' }] }] })).toBe(true);

    expect(isUsageSnapshot(null)).toBe(false);
    expect(isUsageSnapshot({ groups: [] })).toBe(false);
    expect(isUsageSnapshot({ readAt: NOW })).toBe(false);
    expect(isUsageSnapshot({ readAt: NOW, groups: [null] })).toBe(false);
    expect(isUsageSnapshot({ readAt: NOW, groups: [{ buckets: [] }] })).toBe(false);
    expect(isUsageSnapshot({ readAt: NOW, groups: [{ name: 'G' }] })).toBe(false);
    expect(isUsageSnapshot({ readAt: NOW, groups: [{ name: 'G', buckets: [null] }] })).toBe(false);
    expect(isUsageSnapshot({ readAt: NOW, groups: [{ name: 'G', buckets: [{ ...bucket, id: 1 }] }] })).toBe(false);
    expect(isUsageSnapshot({ readAt: NOW, groups: [{ name: 'G', buckets: [{ id: 'x' }] }] })).toBe(false);
    expect(isUsageSnapshot({ readAt: NOW, groups: [{ name: 'G', buckets: [{ id: 'x', name: 'X' }] }] })).toBe(false);
    // agy 1.5.28 leaves the share out when it does not know it.
    expect(isUsageSnapshot({ readAt: NOW, groups: [{ name: 'G', buckets: [{ id: 'x', name: 'X', window: '5h' }] }] })).toBe(
      true,
    );
    expect(isUsageSnapshot({ readAt: NOW, groups: [{ name: 'G', buckets: [{ ...bucket, remaining: '1' }] }] })).toBe(false);
    expect(isUsageSnapshot({ readAt: NOW, groups: [{ name: 'G', buckets: [{ ...bucket, resetsAt: 1 }] }] })).toBe(false);
  });
});

describe('readSidebarMode', () => {
  it('reads the option, session when it is not set', () => {
    expect(readSidebarMode(undefined)).toBe('session');
    expect(readSidebarMode('always')).toBe('always');
    expect(readSidebarMode('off')).toBe('off');
  });

  it('refuses any other value', () => {
    expect(() => readSidebarMode(true)).toThrow('`sidebar` must be "session" (the default), "always" or "off"');
  });
});

describe('toggleSidebarMode', () => {
  it('hides a shown section, and follows the option again when that is what it says', () => {
    expect(toggleSidebarMode('session', 'session')).toBe('off');
    expect(toggleSidebarMode('always', 'off')).toBeNull();
  });

  it('shows a hidden section the way the option would, or as session when the option is off', () => {
    expect(toggleSidebarMode('off', 'session')).toBeNull();
    expect(toggleSidebarMode('off', 'always')).toBeNull();
    expect(toggleSidebarMode('off', 'off')).toBe('session');
  });
});

describe('usedProvider', () => {
  const antigravity = { model: { providerID: 'antigravity' } };
  const other = { model: { providerID: 'openai' } };

  it('is true when the session or one of its messages used the provider', () => {
    expect(usedProvider('antigravity', antigravity, undefined)).toBe(true);
    expect(usedProvider('antigravity', other, [{}, antigravity])).toBe(true);
  });

  it('is false otherwise, also before the TUI has loaded the session', () => {
    expect(usedProvider('antigravity', undefined, undefined)).toBe(false);
    expect(usedProvider('antigravity', {}, [other, {}])).toBe(false);
  });
});

describe('formatUsageError', () => {
  it("answers agy's reason from an unavailable RPC error", () => {
    expect(formatUsageError({ type: 'unavailable', message: 'Unavailable', data: { reason: 'Not signed in.' } })).toBe(
      'Not signed in.',
    );
  });

  it('answers the message of any other error', () => {
    expect(formatUsageError({ type: 'internal', message: 'No such RPC', data: { reason: 1 } })).toBe('No such RPC');
    expect(formatUsageError(new Error('Offline'))).toBe('Offline');
    expect(formatUsageError({ data: null })).toBe('{"data":null}');
    expect(formatUsageError('closed')).toBe('closed');
    expect(formatUsageError(null)).toBe('null');
  });
});
