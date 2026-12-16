import { TURN_REFRESH_AGE, USAGE_MAX_AGE, USAGE_RPC } from './usage.types.ts';

import type { UsageMethod, UsageOptions, UsageRegistration, UsageRpcDefinition, UsageSnapshot } from './usage.types.ts';
import type { RpcCallContext, RpcDomain } from '@opencode/plugin/promise/rpc';

/**
 * Registers the `antigravity` RPC in a location: the `usage` method and the `updated` event (see `USAGE_RPC`). Reads
 * are cached for `USAGE_MAX_AGE`, and calls made while one runs share it, so `agy usage` runs at most once at a time.
 *
 * @param rpc The location's RPC domain (`context.rpc`).
 * @param options How to read the quota, the clock and the log.
 *
 * @returns The registration, to refresh after a turn and to remove.
 */
export async function registerUsage(rpc: RpcDomain, options: UsageOptions): Promise<UsageRegistration> {
  let snapshot: UsageSnapshot | undefined;
  let reading: Promise<UsageSnapshot> | undefined;
  let emit: ((next: UsageSnapshot) => Promise<void>) | undefined;

  async function readFresh(): Promise<UsageSnapshot> {
    const usage = await options.read();
    const next: UsageSnapshot = { readAt: options.now(), groups: usage.groups };
    const changed = JSON.stringify(next.groups) !== JSON.stringify(snapshot?.groups);

    snapshot = next;

    if (changed) {
      await emit?.(next).catch((error: unknown) => options.log('could not send the agy usage update', error));
    }

    return next;
  }

  function read(maxAge: number): Promise<UsageSnapshot> {
    if (snapshot && options.now() - snapshot.readAt < maxAge) {
      return Promise.resolve(snapshot);
    }

    reading ??= readFresh().finally(() => {
      reading = undefined;
    });

    return reading;
  }

  async function usageHandler(input: unknown, context: RpcCallContext<UsageMethod>) {
    try {
      const sessionID: unknown = input && typeof input === 'object' && Reflect.get(input, 'sessionID');

      const [account, session] = await Promise.all([
        read(isRefresh(input) ? 0 : USAGE_MAX_AGE),
        typeof sessionID === 'string' ? options.session?.(sessionID, context.signal) : undefined,
      ]);

      return session ? { ...account, session } : account;
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);

      return context.error('unavailable', reason, { reason });
    }
  }

  const registration = await rpc.register<UsageRpcDefinition>(USAGE_RPC, { usage: usageHandler });

  emit = (next) => registration.events.emit('updated', next);

  let disposed: Promise<void> | undefined;

  return {
    afterTurn: async () => {
      try {
        await read(TURN_REFRESH_AGE);
      } catch (error: unknown) {
        options.log('could not read the agy usage after a turn', error);
      }
    },
    dispose: () => {
      disposed ??= registration.dispose();

      return disposed;
    },
  };
}

function isRefresh(input: unknown): boolean {
  return input !== null && typeof input === 'object' && Reflect.get(input, 'refresh') === true;
}
