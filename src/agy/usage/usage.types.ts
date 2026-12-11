/**
 * The arguments that make `agy` report the account's quota as JSON without opening a conversation (agy 1.5.22).
 */
export const USAGE_ARGS: readonly ['usage', '--json'] = ['usage', '--json'];

/**
 * One quota limit of a model group, as `agy usage --json` reports it in `command.data.groups[].buckets[]`.
 */
export type AgyUsageBucket = {
  /**
   * `agy`'s ID of the limit (`gemini-weekly`, `gemini-5h`, `3p-weekly`, `3p-5h` with agy 1.5.27).
   */
  readonly id: string;
  /**
   * The limit's display name (`Weekly Limit Remaining`).
   */
  readonly name: string;
  /**
   * The period the limit covers (`weekly`, `5h`).
   */
  readonly window: string;
  /**
   * The share of the limit still available, from 0 (used up) to 1 (untouched). Omitted when `agy` does not know it:
   * since agy 1.5.28 it leaves `remaining_fraction` out then, where it used to report 0.
   */
  readonly remaining?: number;
  /**
   * When the limit fully refreshes, as an ISO 8601 time. Omitted while the limit is untouched: `agy` sends no time then.
   */
  readonly resetsAt?: string;
  /**
   * `agy`'s sentence about the limit (`You have used some of your weekly limit, it will fully refresh in 4 days.`).
   * Omitted when `agy` sends none.
   */
  readonly description?: string;
};

/**
 * A group of models that share their limits (`Gemini Models`, `Claude and GPT models`).
 */
export type AgyUsageGroup = {
  /**
   * The group's display name.
   */
  readonly name: string;
  /**
   * `agy`'s sentence about the group, which names its models. Omitted when `agy` sends none.
   */
  readonly description?: string;
  /**
   * The group's limits, in `agy`'s order. May be empty.
   */
  readonly buckets: readonly AgyUsageBucket[];
};

/**
 * The account's quota, as `agy usage --json` reports it.
 */
export type AgyUsage = {
  /**
   * The model groups, in `agy`'s order. May be empty.
   */
  readonly groups: readonly AgyUsageGroup[];
};

/**
 * How to run `agy usage`.
 */
export type AgyUsageOptions = {
  /**
   * The executable to run: the plugin's `command` option, `agy` on PATH by default. Its `args` option is for `agy acp`
   * only and is not passed.
   */
  readonly command: string;
  /**
   * How long `agy` may take before it is stopped and the read fails, in milliseconds.
   */
  readonly timeout: number;
};
