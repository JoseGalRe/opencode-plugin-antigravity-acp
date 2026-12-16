import { SIDEBAR_MODES, USAGE_WINDOWS } from './usage-view.types.ts';

import type { AgyUsageBucket, AgyUsageGroup } from '../../agy/usage/usage.types.ts';
import type { UsageSnapshot } from '../usage/usage.types.ts';
import type { SessionLike, SidebarMode, UsageRow } from './usage-view.types.ts';

/**
 * The name the TUI gives the model groups other than Gemini, as OpenChamber's Usage card does.
 */
const OTHERS = 'Others';

/**
 * The name the TUI gives the Gemini model group.
 */
const GEMINI = 'Gemini models';

/**
 * The Gemini model group's name where room is short, as in the TUI's sidebar.
 */
const GEMINI_SHORT = 'Gemini';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function isBucket(value: unknown): value is AgyUsageBucket {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    'name' in value &&
    typeof value.name === 'string' &&
    'window' in value &&
    typeof value.window === 'string' &&
    (!('remaining' in value) || typeof value.remaining === 'number') &&
    (!('resetsAt' in value) || typeof value.resetsAt === 'string')
  );
}

function isGroup(value: unknown): value is AgyUsageGroup {
  return (
    typeof value === 'object' &&
    value !== null &&
    'name' in value &&
    typeof value.name === 'string' &&
    'buckets' in value &&
    Array.isArray(value.buckets) &&
    value.buckets.every(isBucket)
  );
}

/**
 * Whether the `antigravity` RPC's `usage` answered a `UsageSnapshot`: the client types its output as `unknown`.
 *
 * @param value What `client.rpc(USAGE_RPC).usage` resolved to.
 *
 * @returns `true` when it has the groups and limits `formatUsage` reads.
 */
export function isUsageSnapshot(value: unknown): value is UsageSnapshot {
  return (
    typeof value === 'object' &&
    value !== null &&
    'readAt' in value &&
    typeof value.readAt === 'number' &&
    'groups' in value &&
    Array.isArray(value.groups) &&
    value.groups.every(isGroup) &&
    (!('session' in value) ||
      (typeof value.session === 'object' &&
        value.session !== null &&
        'used' in value.session &&
        typeof value.session.used === 'number' &&
        value.session.used >= 0 &&
        Number.isSafeInteger(value.session.used) &&
        'size' in value.session &&
        typeof value.session.size === 'number' &&
        value.session.size > 0 &&
        Number.isSafeInteger(value.session.size) &&
        'total' in value.session &&
        typeof value.session.total === 'number' &&
        value.session.total >= 0 &&
        Number.isSafeInteger(value.session.total)))
  );
}

function isGeminiGroup(group: AgyUsageGroup): boolean {
  return group.buckets.some((bucket) => bucket.id.startsWith('gemini-'));
}

function duration(milliseconds: number): string {
  const days = Math.floor(milliseconds / DAY);
  const hours = Math.floor((milliseconds % DAY) / HOUR);
  const minutes = Math.ceil((milliseconds % HOUR) / MINUTE);

  if (days > 0) {
    return `${days}d ${hours}h`;
  }

  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}

function resetsIn(bucket: AgyUsageBucket, now: number): string | undefined {
  const reset = Date.parse(bucket.resetsAt ?? '');

  return Number.isFinite(reset) && reset > now ? duration(reset - now) : undefined;
}

/**
 * The quota as table rows, the way OpenChamber's Antigravity Usage card shows it: the Gemini group's 5-hour and weekly
 * windows first, then each other group (Claude and GPT) as `Others`. A window not used yet has no reset.
 *
 * @param snapshot The quota the `antigravity` RPC answered.
 * @param now The current time in milliseconds since the epoch, to say when each window resets.
 *
 * @returns One row per group and window, in order; none when `agy` reported no 5h or weekly window.
 */
export function usageRows(snapshot: UsageSnapshot, now: number): UsageRow[] {
  const groups = snapshot.groups.toSorted((left, right) => Number(isGeminiGroup(right)) - Number(isGeminiGroup(left)));

  const width = Math.max(...USAGE_WINDOWS.map((window) => window.length));
  const rows: UsageRow[] = [];

  let others = false;

  if (snapshot.session) {
    const { used, size, total } = snapshot.session;

    rows.push({
      category: 'Session',
      title: 'Context',
      description: `${used} / ${size} tokens`,
      footer: `${total} total tokens`,
      value: 0,
      label: 'Context',
      detail: `${Math.round((100 * used) / size)}% · ${total} total`,
    });
  }

  for (const group of groups) {
    const buckets = USAGE_WINDOWS.flatMap((window) => group.buckets.find((bucket) => bucket.window === window) ?? []);

    if (buckets.length === 0) {
      continue;
    }

    let category = GEMINI;
    let short = GEMINI_SHORT;

    if (!isGeminiGroup(group)) {
      category = others ? group.name : OTHERS;
      short = category;
      others = true;
    }

    for (const bucket of buckets) {
      const reset = resetsIn(bucket, now);

      // `agy` did not say how much is left: shown as unknown, not as used up.
      const used =
        bucket.remaining === undefined
          ? undefined
          : `${Math.round(Math.min(100, Math.max(0, (1 - bucket.remaining) * 100)) * 10) / 10}%`;

      let footer = `resets in ${reset}`;

      if (reset === undefined) {
        footer = used === undefined ? 'no reset time' : 'not used yet';
      }

      rows.push({
        category,
        title: bucket.window.padEnd(width),
        description: used === undefined ? 'quota info unavailable' : `${used} used`,
        footer,
        value: rows.length,
        label: `${short} ${bucket.window}`,
        detail: [used ?? 'unavailable', ...(reset === undefined ? [] : [reset])].join(' · '),
      });
    }
  }

  return rows;
}

/**
 * Reads the plugin option `sidebar`.
 *
 * @param value The option as OpenCode passes it; `undefined` when it is not set.
 *
 * @returns The mode, `session` when the option is not set.
 */
export function readSidebarMode(value: unknown): SidebarMode {
  if (value === undefined) {
    return 'session';
  }

  const mode = SIDEBAR_MODES.find((candidate) => candidate === value);

  if (mode === undefined) {
    throw new Error('The antigravity plugin option `sidebar` must be "session" (the default), "always" or "off"');
  }

  return mode;
}

/**
 * What the palette's toggle stores: it hides a shown section and shows a hidden one the way the option would, or as
 * `session` when the option is `off`. A mode equal to the option stores nothing, so the option rules again.
 *
 * @param current The mode in effect: the stored one, else the option.
 * @param option The plugin option `sidebar`.
 *
 * @returns The mode to store, or `null` to follow the option.
 */
export function toggleSidebarMode(current: SidebarMode, option: SidebarMode): SidebarMode | null {
  let next: SidebarMode = 'off';

  if (current === 'off') {
    next = option === 'off' ? 'session' : option;
  }

  return next === option ? null : next;
}

/**
 * Whether a session has used a provider: its selected model, or the model of any of its messages, is one of its.
 *
 * @param providerID The provider, such as `antigravity`.
 * @param session The session, or `undefined` while the TUI has not loaded it.
 * @param messages The session's messages, or `undefined` while the TUI has not loaded them.
 *
 * @returns `true` when the session or one of its messages names the provider.
 */
export function usedProvider(
  providerID: string,
  session: SessionLike | undefined,
  messages: readonly SessionLike[] | undefined,
): boolean {
  return (
    session?.model?.providerID === providerID || (messages ?? []).some((message) => message.model?.providerID === providerID)
  );
}

/**
 * Why the quota could not be read, for the user: `agy`'s own reason when the RPC answered `unavailable`.
 *
 * @param error What `client.rpc(USAGE_RPC).usage` rejected with: `{ type, message, data }` for an RPC error.
 *
 * @returns The reason.
 */
export function formatUsageError(error: unknown): string {
  if (typeof error !== 'object' || error === null) {
    return String(error);
  }

  const reason =
    'data' in error && typeof error.data === 'object' && error.data !== null && 'reason' in error.data
      ? error.data.reason
      : undefined;

  if (typeof reason === 'string') {
    return reason;
  }

  return 'message' in error && typeof error.message === 'string' ? error.message : JSON.stringify(error);
}
