import type { StreamPart } from '../ai-sdk/ai-sdk.types.ts';

/**
 * The stream part and the result format chosen on the first ACP event for a tool ID.
 */
export type DisplayedCall = {
  /**
   * The provider-executed call the turn streams once.
   */
  readonly call: Extract<StreamPart, { type: 'tool-call' }>;
  /**
   * Whether the arguments matched a known mapping and the result should use OpenCode's text or error format.
   */
  readonly mapped: boolean;
};

/**
 * The name and arguments OpenCode shows for a call executed by `agy`.
 */
export type ToolDisplay = {
  /**
   * The display name for recognized inputs, otherwise the ACP name or kind.
   */
  readonly name: string;
  /**
   * The arguments serialized into the provider-executed call by `displayCall`.
   */
  readonly input: Record<string, unknown>;
};
