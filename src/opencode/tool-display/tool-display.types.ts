/**
 * The name and arguments OpenCode shows for a call executed by `agy`.
 */
export type ToolDisplay = {
  /**
   * OpenCode's built-in tool name for recognized inputs, otherwise the ACP name or kind.
   */
  readonly name: string;
  /**
   * The arguments serialized into the provider-executed call by `displayCall`.
   */
  readonly input: Record<string, unknown>;
};
