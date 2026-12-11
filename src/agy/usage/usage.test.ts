import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, afterEach, describe, expect, it, vi } from 'vite-plus/test';

import { parseAgyUsage, readAgyUsage } from './usage.ts';

const FAKE_AGY = fileURLToPath(new URL('../../../tests/fixtures/fake-agy.ts', import.meta.url));
const BIN_DIR = mkdtempSync(join(realpathSync(tmpdir()), 'agy-usage-test-'));
const FAKE_AGY_BIN = join(BIN_DIR, 'fake-agy');

writeFileSync(FAKE_AGY_BIN, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE_AGY)} "$@"\n`);
chmodSync(FAKE_AGY_BIN, 0o755);

function group(remaining: unknown) {
  return {
    status: 'SUCCESS',
    command: {
      data: { groups: [{ name: 'G', buckets: [{ id: 'b', name: 'B', window: '5h', remaining_fraction: remaining }] }] },
    },
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(() => {
  rmSync(BIN_DIR, { recursive: true, force: true });
});

describe('readAgyUsage', () => {
  it('reads every well-formed group and limit of agy usage --json, leaving malformed ones out', async () => {
    const usage = await readAgyUsage({ command: FAKE_AGY_BIN, timeout: 10_000 });

    expect(usage).toEqual({
      groups: [
        {
          name: 'Gemini Models',
          description: 'Models within this group: Gemini 4 Neon, Gemini 4 Carbon',
          buckets: [
            {
              id: 'gemini-weekly',
              name: 'Weekly Limit Remaining',
              description: 'You have used some of your weekly limit.',
              window: 'weekly',
              remaining: 0.54,
              resetsAt: '2026-12-13T19:03:43Z',
            },
            { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining: 1 },
          ],
        },
        {
          name: 'Claude and GPT models',
          buckets: [{ id: '3p-weekly', name: 'Weekly', window: 'weekly', remaining: 1 }],
        },
      ],
    });
  });

  it('fails with agy’s own reason when it is not signed in or has no quota to show', async () => {
    vi.stubEnv('FAKE_AGY_USAGE', 'fail');

    await expect(readAgyUsage({ command: FAKE_AGY_BIN, timeout: 10_000 })).rejects.toThrow(
      'agy usage failed: not signed in: run agy to sign in',
    );

    vi.stubEnv('FAKE_AGY_USAGE', 'api-key');

    await expect(readAgyUsage({ command: FAKE_AGY_BIN, timeout: 10_000 })).rejects.toThrow(
      'agy usage failed: Quota is not available with a Gemini API key; see AI Studio.',
    );
  });

  it('fails on an answer in an unknown shape and when agy is missing', async () => {
    vi.stubEnv('FAKE_AGY_USAGE', 'text');

    await expect(readAgyUsage({ command: FAKE_AGY_BIN, timeout: 10_000 })).rejects.toThrow(
      'a shape this plugin does not know: Gemini Models 54%',
    );

    vi.stubEnv('FAKE_AGY_USAGE', 'empty');

    await expect(readAgyUsage({ command: FAKE_AGY_BIN, timeout: 10_000 })).rejects.toThrow(
      'a shape this plugin does not know: no output',
    );

    await expect(readAgyUsage({ command: join(BIN_DIR, 'missing-agy'), timeout: 10_000 })).rejects.toThrow(
      /agy usage failed: .*ENOENT/,
    );
  });
});

describe('parseAgyUsage', () => {
  it('accepts only a successful answer with groups', () => {
    expect(parseAgyUsage({ status: 'SUCCESS', command: { data: { groups: [] } } })).toEqual({ groups: [] });
    expect(parseAgyUsage({ status: 'SUCCESS', command: { data: {} } })).toBeUndefined();
    expect(parseAgyUsage({ status: 'ERROR', command: { data: { groups: [] } } })).toBeUndefined();
    expect(parseAgyUsage(null)).toBeUndefined();
    expect(parseAgyUsage('SUCCESS')).toBeUndefined();
  });

  it('leaves out limits whose remaining share is not between 0 and 1', () => {
    expect(parseAgyUsage(group(-0.1))?.groups[0]?.buckets).toEqual([]);
    expect(parseAgyUsage(group(Number.NaN))?.groups[0]?.buckets).toEqual([]);
    expect(parseAgyUsage(group('1'))?.groups[0]?.buckets).toEqual([]);
    expect(parseAgyUsage(group(0))?.groups[0]?.buckets).toHaveLength(1);
  });

  it('keeps a limit whose remaining share agy left out, as unknown (agy 1.5.28)', () => {
    expect(parseAgyUsage(group(undefined))?.groups[0]?.buckets).toEqual([{ id: 'b', name: 'B', window: '5h' }]);
  });
});
