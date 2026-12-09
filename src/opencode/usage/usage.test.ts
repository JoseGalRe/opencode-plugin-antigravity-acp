import { describe, expect, it, vi } from 'vite-plus/test';

import { registerUsage } from './usage.ts';
import { TURN_REFRESH_AGE, USAGE_MAX_AGE, USAGE_RPC } from './usage.types.ts';

import type { AgyUsage } from '../../agy/usage/usage.types.ts';
import type { UsageOptions } from './usage.types.ts';
import type { RpcDomain } from '@opencode/plugin/promise/rpc';

type Handler = (input: unknown, context: { signal: AbortSignal; error: typeof fail }) => Promise<unknown>;

type Log = UsageOptions['log'];

type Read = UsageOptions['read'];

function fail(type: string, message: string, data: unknown) {
  return { type, message, data };
}

function usageOf(remaining: number): AgyUsage {
  return {
    groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', name: 'Weekly', window: 'weekly', remaining }] }],
  };
}

function createRpc() {
  const emitted: unknown[] = [];

  let handler: Handler | undefined;
  let disposals = 0;
  let failEmit = false;

  const rpc = {
    register: (definition: unknown, handlers: { usage: Handler }) => {
      expect(definition).toBe(USAGE_RPC);

      handler = handlers.usage;

      return Promise.resolve({
        dispose: () => {
          disposals += 1;

          return Promise.resolve();
        },
        events: {
          emit: (name: string, data: unknown) => {
            if (failEmit) {
              return Promise.reject(new Error('emit failed'));
            }

            emitted.push({ name, data });

            return Promise.resolve();
          },
        },
      });
    },
  } as unknown as RpcDomain;

  return {
    rpc,
    emitted,
    call: (input: unknown) => handler?.(input, { signal: new AbortController().signal, error: fail }),
    disposals: () => disposals,
    failEmits: () => {
      failEmit = true;
    },
  };
}

describe('registerUsage', () => {
  it('answers the quota, reuses it within USAGE_MAX_AGE, and reads again on refresh or once it is older', async () => {
    const harness = createRpc();
    const read = vi.fn<Read>(() => Promise.resolve(usageOf(0.5)));

    let now = 1_000;

    await registerUsage(harness.rpc, { read, now: () => now, log: vi.fn<Log>() });

    expect(await harness.call({})).toEqual({ readAt: 1_000, ...usageOf(0.5) });

    now += USAGE_MAX_AGE - 1;

    expect(await harness.call({})).toMatchObject({ readAt: 1_000 });
    expect(read).toHaveBeenCalledTimes(1);

    expect(await harness.call({ refresh: true })).toMatchObject({ readAt: now });
    expect(read).toHaveBeenCalledTimes(2);

    now += USAGE_MAX_AGE;

    await harness.call(null);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('shares one read among calls made while it runs, and sends updated only when the quota changes', async () => {
    const harness = createRpc();

    let remaining = 0.5;
    let finish: (() => void) | undefined;

    const read = vi.fn<Read>(
      () =>
        new Promise<AgyUsage>((resolve) => {
          finish = () => resolve(usageOf(remaining));
        }),
    );

    await registerUsage(harness.rpc, { read, now: () => 0, log: vi.fn<Log>() });

    const first = harness.call({ refresh: true });
    const second = harness.call({ refresh: true });

    finish?.();

    expect(await first).toBe(await second);
    expect(read).toHaveBeenCalledTimes(1);
    expect(harness.emitted).toEqual([{ name: 'updated', data: { readAt: 0, ...usageOf(0.5) } }]);

    const same = harness.call({ refresh: true });

    finish?.();
    await same;

    expect(harness.emitted).toHaveLength(1);

    remaining = 0.4;

    const changed = harness.call({ refresh: true });

    finish?.();
    await changed;

    expect(harness.emitted).toHaveLength(2);
  });

  it('answers unavailable with agy’s reason, and logs a failed update without failing the call', async () => {
    const harness = createRpc();
    const log = vi.fn<Log>();

    const read = vi
      .fn<() => Promise<AgyUsage>>()
      .mockRejectedValueOnce(new Error('agy usage failed: not signed in'))
      .mockRejectedValueOnce('plain failure')
      .mockResolvedValue(usageOf(1));

    await registerUsage(harness.rpc, { read, now: () => 0, log });

    expect(await harness.call({})).toEqual({
      type: 'unavailable',
      message: 'agy usage failed: not signed in',
      data: { reason: 'agy usage failed: not signed in' },
    });

    expect(await harness.call({})).toMatchObject({ type: 'unavailable', message: 'plain failure' });

    harness.failEmits();

    expect(await harness.call({})).toEqual({ readAt: 0, ...usageOf(1) });
    expect(log).toHaveBeenCalledWith('could not send the agy usage update', expect.any(Error));
  });

  it('reads again after a turn unless the last read is recent, logging failures, and disposes once', async () => {
    const harness = createRpc();
    const log = vi.fn<Log>();

    const read = vi
      .fn<() => Promise<AgyUsage>>()
      .mockResolvedValueOnce(usageOf(0.9))
      .mockRejectedValueOnce(new Error('agy usage failed: offline'));

    let now = 0;

    const usage = await registerUsage(harness.rpc, { read, now: () => now, log });

    await usage.afterTurn();
    await usage.afterTurn();

    expect(read).toHaveBeenCalledTimes(1);

    now = TURN_REFRESH_AGE;

    await usage.afterTurn();

    expect(read).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledWith('could not read the agy usage after a turn', expect.any(Error));

    await Promise.all([usage.dispose(), usage.dispose()]);

    expect(harness.disposals()).toBe(1);
  });
});
