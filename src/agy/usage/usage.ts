import { execFile } from 'node:child_process';
import { homedir } from 'node:os';

import { USAGE_ARGS } from './usage.types.ts';

import type { AgyUsage, AgyUsageBucket, AgyUsageGroup, AgyUsageOptions } from './usage.types.ts';

/**
 * The most output `agy usage --json` may write, in bytes; its answer is about 2 KB.
 */
const MAX_OUTPUT = 1_048_576;

/**
 * Runs `agy usage --json` and reads the account's quota from its answer. `agy` makes the request; it opens no
 * conversation and spends no quota.
 *
 * @param options The executable and how long it may take.
 *
 * @returns Resolves to the quota; rejects when `agy` fails, is not signed in with an account that has quota (a Gemini
 * API key has none), or answers in a shape this plugin does not know.
 */
export function readAgyUsage(options: AgyUsageOptions): Promise<AgyUsage> {
  return new Promise((resolve, reject) => {
    function answered(error: Error | null, stdout: string, stderr: string): void {
      if (error) {
        const reason = firstLine(stderr) ?? firstLine(answerText(stdout)) ?? error.message;

        reject(new Error(`agy usage failed: ${reason}`, { cause: error }));

        return;
      }

      const usage = parseAgyUsage(parseJson(stdout));

      if (usage) {
        resolve(usage);

        return;
      }

      reject(new Error(`agy usage answered in a shape this plugin does not know: ${firstLine(stdout) ?? 'no output'}`));
    }

    execFile(
      options.command,
      [...USAGE_ARGS],
      { cwd: homedir(), encoding: 'utf8', maxBuffer: MAX_OUTPUT, timeout: options.timeout, windowsHide: true },
      answered,
    );
  });
}

/**
 * Reads the quota from the JSON `agy usage --json` prints.
 *
 * @param value The parsed output.
 *
 * @returns The quota, or `undefined` when the answer did not succeed or has no groups in a known shape. Malformed
 * groups and limits are left out.
 */
export function parseAgyUsage(value: unknown): AgyUsage | undefined {
  if (fieldOf(value, 'status') !== 'SUCCESS') {
    return undefined;
  }

  const groups = fieldOf(fieldOf(fieldOf(value, 'command'), 'data'), 'groups');

  if (!Array.isArray(groups)) {
    return undefined;
  }

  return { groups: groups.flatMap(toGroup) };
}

function toGroup(value: unknown): AgyUsageGroup[] {
  const name = fieldOf(value, 'name');
  const buckets = fieldOf(value, 'buckets');

  if (typeof name !== 'string' || !Array.isArray(buckets)) {
    return [];
  }

  const description = fieldOf(value, 'description');

  const group: AgyUsageGroup = {
    name,
    buckets: buckets.flatMap(toBucket),
  };

  return [typeof description === 'string' && description.length > 0 ? { ...group, description } : group];
}

function toBucket(value: unknown): AgyUsageBucket[] {
  const id = fieldOf(value, 'id');
  const name = fieldOf(value, 'name');
  const window = fieldOf(value, 'window');
  const remaining = fieldOf(value, 'remaining_fraction');

  // A missing share is unknown (agy 1.5.28 leaves it out); one in another shape makes the bucket unreadable.
  if (
    typeof id !== 'string' ||
    typeof name !== 'string' ||
    typeof window !== 'string' ||
    (remaining !== undefined && !isFraction(remaining))
  ) {
    return [];
  }

  const resetsAt = fieldOf(value, 'reset_time');
  const description = fieldOf(value, 'description');

  return [
    {
      id,
      name,
      window,
      ...(remaining === undefined ? {} : { remaining }),
      ...(typeof resetsAt === 'string' && resetsAt.length > 0 ? { resetsAt } : {}),
      ...(typeof description === 'string' && description.length > 0 ? { description } : {}),
    },
  ];
}

function isFraction(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function fieldOf(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object' ? Reflect.get(value, key) : undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function answerText(stdout: string): string {
  const response = fieldOf(parseJson(stdout), 'response');

  return typeof response === 'string' ? response : '';
}

function firstLine(text: string): string | undefined {
  return text
    .split('\n')
    .map((candidate) => candidate.trim())
    .find((candidate) => candidate.length > 0);
}
