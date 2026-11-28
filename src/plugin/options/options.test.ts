import { describe, expect, it } from 'vite-plus/test';

import { readOptions } from './options.ts';
import { DEFAULT_IDLE_TIMEOUT } from './options.types.ts';

describe('readOptions', () => {
  it('runs agy from PATH with no extra flags and the default idle timeout', () => {
    expect(readOptions({})).toEqual({ command: 'agy', args: [], idleTimeout: DEFAULT_IDLE_TIMEOUT });
  });

  it('takes a command and extra flags', () => {
    expect(readOptions({ command: '/opt/agy/bin/agy', args: ['--sandbox'] })).toEqual({
      command: '/opt/agy/bin/agy',
      args: ['--sandbox'],
      idleTimeout: DEFAULT_IDLE_TIMEOUT,
    });
  });

  it('refuses to point agy at another backend', () => {
    expect(() => readOptions({ args: ['--cloud_code_endpoint=https://example.com'] })).toThrow('--cloud_code_endpoint');
    expect(() => readOptions({ args: ['--cloud-code-endpoint', 'https://example.com'] })).toThrow('--cloud-code-endpoint');
  });

  it('takes the auto-compaction threshold in the forms agy accepts', () => {
    expect(readOptions({ autoCompact: 700_000 })).toMatchObject({ autoCompact: '700000' });

    for (const value of ['700000', '800K', '0.5M', '80%']) {
      expect(readOptions({ autoCompact: value })).toMatchObject({ autoCompact: value });
    }

    for (const value of ['', 'lots', '80 %', -5, 1.5]) {
      expect(() => readOptions({ autoCompact: value })).toThrow('`autoCompact`');
    }
  });

  it('takes an idle timeout duration or 0 to disable idle shutdown', () => {
    expect(readOptions({ idleTimeout: 0 })).toMatchObject({ idleTimeout: 0 });
    expect(readOptions({ idleTimeout: '0' })).toMatchObject({ idleTimeout: 0 });
    expect(readOptions({ idleTimeout: '500ms' })).toMatchObject({ idleTimeout: 500 });
    expect(readOptions({ idleTimeout: '30s' })).toMatchObject({ idleTimeout: 30_000 });
    expect(readOptions({ idleTimeout: '15m' })).toMatchObject({ idleTimeout: 900_000 });
    expect(readOptions({ idleTimeout: '0.5h' })).toMatchObject({ idleTimeout: 1_800_000 });

    for (const value of ['', '10', '10 m', '-5m', `${'9'.repeat(400)}s`, 60, false]) {
      expect(() => readOptions({ idleTimeout: value })).toThrow('`idleTimeout`');
    }
  });

  it('rejects options of the wrong type', () => {
    expect(() => readOptions({ command: 42 })).toThrow('`command`');
    expect(() => readOptions({ args: '--sandbox' })).toThrow('`args`');
  });
});
