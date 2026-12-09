import type { AgyUsage } from '../../agy/usage/usage.types.ts';
import type { Rpc } from '@opencode/plugin';

/**
 * How long a quota read answers the `usage` method before `agy` is asked again, in milliseconds.
 */
export const USAGE_MAX_AGE = 60_000;

/**
 * How old the last read must be before the end of a turn reads the quota again, in milliseconds: back-to-back turns
 * reuse it.
 */
export const TURN_REFRESH_AGE = 30_000;

/**
 * How long `agy usage` may take, in milliseconds.
 */
export const USAGE_TIMEOUT = 30_000;

/**
 * The account's quota with the time it was read.
 */
export type UsageSnapshot = AgyUsage & {
  /**
   * When `agy` reported it, in milliseconds since the epoch.
   */
  readonly readAt: number;
};

/**
 * The RPC the plugin registers in each OpenCode location, `antigravity`: the method `usage` answers the account's
 * quota (`{}`, or `{ "refresh": true }` to skip the cached read) as a `UsageSnapshot`, or the error `unavailable` with
 * `agy`'s reason; the event `updated` (`rpc.antigravity.updated`) carries a new snapshot whenever the quota changes,
 * also after a turn.
 */
export type UsageRpcDefinition = Rpc.PortableDefinition & {
  /**
   * The RPC's ID, `antigravity`.
   */
  readonly id: 'antigravity';
  /**
   * The method `usage`.
   */
  readonly methods: {
    /**
     * Answers the quota.
     */
    readonly usage: UsageMethod;
  };
  /**
   * The event `updated`.
   */
  readonly events: {
    /**
     * Carries a new snapshot.
     */
    readonly updated: Rpc.PortableEventDefinition;
  };
};

/**
 * The `usage` method, with the one error it declares.
 */
export type UsageMethod = Rpc.PortableMethod & {
  /**
   * The method's errors.
   */
  readonly errors: {
    /**
     * `agy` could not report the quota: not signed in, signed in with a Gemini API key (which has no quota), missing,
     * or answering in an unknown shape. Its data is `{ reason }`, `agy`'s own reason.
     */
    readonly unavailable: Rpc.PortableValueSchema;
  };
};

/**
 * The JSON Schema of an `AgyUsageBucket`.
 */
const BUCKET_SCHEMA = {
  type: 'object',
  properties: {
    id: {
      type: 'string',
    },
    name: {
      type: 'string',
    },
    window: {
      type: 'string',
    },
    remaining: {
      type: 'number',
      minimum: 0,
      maximum: 1,
    },
    resetsAt: {
      type: 'string',
    },
    description: {
      type: 'string',
    },
  },
  required: ['id', 'name', 'window', 'remaining'],
  additionalProperties: false,
} as const;

/**
 * The JSON Schema of a `UsageSnapshot`.
 */
const SNAPSHOT_SCHEMA = {
  type: 'object',
  properties: {
    readAt: {
      type: 'number',
    },
    groups: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
          },
          description: {
            type: 'string',
          },
          buckets: {
            type: 'array',
            items: BUCKET_SCHEMA,
          },
        },
        required: ['name', 'buckets'],
        additionalProperties: false,
      },
    },
  },
  required: ['readAt', 'groups'],
  additionalProperties: false,
} as const;

/**
 * The `antigravity` RPC: see `UsageRpcDefinition`. Clients and the plugin's other parts call it as
 * `client.rpc(USAGE_RPC).usage({})`.
 */
export const USAGE_RPC: UsageRpcDefinition = {
  id: 'antigravity',
  methods: {
    usage: {
      input: {
        type: 'object',
        properties: {
          refresh: {
            type: 'boolean',
          },
        },
        additionalProperties: false,
      },
      output: SNAPSHOT_SCHEMA,
      errors: {
        unavailable: {
          type: 'object',
          properties: {
            reason: {
              type: 'string',
            },
          },
          required: ['reason'],
          additionalProperties: false,
        },
      },
    },
  },
  events: {
    updated: {
      schema: SNAPSHOT_SCHEMA,
    },
  },
};

/**
 * How `registerUsage` reads the quota and reports trouble.
 */
export type UsageOptions = {
  /**
   * Reads the quota from `agy`: `readAgyUsage` with the plugin's `command`.
   *
   * @returns Resolves to the quota; rejects with `agy`'s reason.
   *
   * @example
   * ```ts
   * read: () => readAgyUsage({ command: options.command, timeout: USAGE_TIMEOUT }),
   * ```
   */
  readonly read: () => Promise<AgyUsage>;
  /**
   * The current time in milliseconds since the epoch; `Date.now` outside tests.
   *
   * @returns The time.
   *
   * @example
   * ```ts
   * now: Date.now,
   * ```
   */
  readonly now: () => number;
  /**
   * Reports a read that failed outside a call to `usage`, such as the one after a turn.
   *
   * @param message What failed.
   * @param error The error.
   *
   * @example
   * ```ts
   * log: (message, error) => console.warn(`[antigravity] ${message}`, error),
   * ```
   */
  readonly log: (message: string, error: unknown) => void;
};

/**
 * The registered `antigravity` RPC of one location.
 */
export type UsageRegistration = {
  /**
   * Reads the quota again after a turn, unless the last read is newer than `TURN_REFRESH_AGE`, and sends `updated`
   * when it changed. Failures are logged; it never rejects, so callers may leave it unawaited.
   *
   * @returns Resolves once the read is over.
   *
   * @example
   * ```ts
   * void usage.afterTurn();
   * ```
   */
  readonly afterTurn: () => Promise<void>;
  /**
   * Removes the RPC from the location. Safe to call more than once.
   *
   * @returns Resolves once it is removed.
   *
   * @example
   * ```ts
   * await usage.dispose();
   * ```
   */
  readonly dispose: () => Promise<void>;
};
