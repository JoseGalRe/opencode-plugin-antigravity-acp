import type { StreamPart } from '../ai-sdk/ai-sdk.types.ts';
import type { PromptResponse, SessionUpdate, ToolCallContent } from '@agentclientprotocol/sdk';

/**
 * Turns one ACP turn into the stream parts of one OpenCode model call. It keeps the state a turn needs: the open
 * text or reasoning block, the tool calls seen and the latest context usage. Create one per turn.
 */
export type TurnTranslator = {
  /**
   * Translates one `session/update` of the turn, in the order `agy` sent them.
   *
   * @param update The update, without its session ID.
   *
   * @returns The parts to stream for it, often none (plans, commands and mode changes are not streamed).
   *
   * @example
   * ```ts
   * for (const part of translator.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi' } })) {
   *   controller.enqueue(part);
   * }
   * ```
   */
  readonly update: (update: SessionUpdate) => StreamPart[];
  /**
   * Whether one of `agy`'s own tool calls (streamed as provider-executed) still waits for its result. A model call is
   * not parked then: the result belongs in the same step as its call.
   *
   * @returns `true` while any streamed tool call is unsettled.
   *
   * @example
   * ```ts
   * if (!translator.unsettled()) {
   *   emit(translator.park());
   * }
   * ```
   */
  readonly unsettled: () => boolean;
  /**
   * Settles every one of `agy`'s own tool calls still waiting for its result, with a result that says it is still
   * running in `agy`, so the model call can park without it. Use it when one of them would hold a bridged call past
   * `agy`'s deadline (a command `agy` left running in the background never settles). Their later updates add nothing.
   * Calling it again settles only the calls seen since.
   *
   * @returns The parts to stream: one `tool-result` per call it settles, or none.
   *
   * @example
   * ```ts
   * emit(translator.release());
   * emit(translator.park());
   * ```
   */
  readonly release: () => StreamPart[];
  /**
   * Records why OpenCode refused the permission for one of `agy`'s tool calls. When that call then fails, its result
   * starts with the reason, so the user sees why rather than only `agy`'s own "user denied" text. Calling it again for
   * the same call replaces the reason.
   *
   * @param toolCallId `agy`'s ID for the call.
   * @param reason What OpenCode said (`Permission denied: shell`).
   *
   * @example
   * ```ts
   * translator.refuse('call_5565834803773175100', 'Permission denied: shell');
   * ```
   */
  readonly refuse: (toolCallId: string, reason: string) => void;
  /**
   * Streams a call `agy` made to the bridge as a tool call OpenCode runs (not provider-executed). Call it when the
   * bridge receives the MCP `tools/call`.
   *
   * @param toolCallId The bridge's ID for the call, which OpenCode's `tool-result` carries back.
   * @param toolName The OpenCode tool (`skill`).
   * @param input The arguments as a JSON string.
   *
   * @returns The parts: the open block's end, then the `tool-call`.
   *
   * @example
   * ```ts
   * emit(translator.bridgeCall('opencode-1', 'skill', JSON.stringify({ name: 'tdd' })));
   * ```
   */
  readonly bridgeCall: (toolCallId: string, toolName: string, input: string) => StreamPart[];
  /**
   * Hands one of `agy`'s own tool calls over to OpenCode, which now runs it in its place (`agy`'s `ask_question`
   * becomes OpenCode's `question`): a call already streamed is settled with a result that says so, so the model call
   * can park; a call not seen yet is never streamed. Its later updates are dropped either way. Calling it again for
   * the same call adds nothing.
   *
   * @param toolCallId `agy`'s ID for the call.
   *
   * @returns The parts to stream: the call's result, or none.
   *
   * @example
   * ```ts
   * emit(translator.handOver('call_444137294219377437'));
   * ```
   */
  readonly handOver: (toolCallId: string) => StreamPart[];
  /**
   * Ends the current model call while the turn waits for OpenCode to run bridged tools: closes the open block and
   * adds a `finish` with `tool-calls`. The turn goes on in the next model call; `finish` still ends it.
   *
   * @returns The closing parts, the last one being `finish`. Its input is the context used so far (0 before any
   * `usage_update`).
   *
   * @example
   * ```ts
   * for (const part of translator.park()) {
   *   controller.enqueue(part);
   * }
   * controller.close();
   * ```
   */
  readonly park: () => StreamPart[];
  /**
   * Separates the failed prompt's usage from a continuation in the same stream. Call once before dispatch.
   *
   * @param response The failed prompt's ACP result, whose usage is kept as a fallback.
   * @returns A visible notice in the current stream.
   *
   * @example
   * ```ts
   * emit(turn, turn.translator.beginContinuation(response));
   * ```
   */
  readonly beginContinuation: (response: PromptResponse) => StreamPart[];
  /**
   * Ends the turn: closes the open block, settles tool calls that never finished as errors, and adds the `finish`
   * part. Call it once, after `session/prompt` resolved. When the translator knows the ACP session and `agy` gave the
   * turn's messages a `messageId`, `finish` carries both as `providerMetadata.antigravity` (an `AgyTurnRef`): OpenCode
   * keeps it with the assistant message, and copies it into forks, which is how a fork cut after this turn finds
   * where to cut `agy`'s conversation.
   *
   * A cancellation ends with an `error` part. A preceding `finish` carries the usage or fork point when available;
   * OpenCode records those on failed steps too. The runner's cancellation wins over a racing ACP response.
   *
   * @param response The `session/prompt` response with the turn's `stopReason`.
   * @param cause Why the plugin cancelled the turn. Omitted: use the ACP stop reason.
   * @param error A terminal failure after an ACP response, if any. Cancellation takes precedence.
   *
   * @returns The closing parts, the last one being `finish`, or `error` for a failed or cancelled turn.
   *
   * @example
   * ```ts
   * const response = await acp.prompt({ sessionId, prompt }, signal);
   *
   * for (const part of translator.finish(response)) {
   *   controller.enqueue(part);
   * }
   * ```
   */
  readonly finish: (response: PromptResponse, cause?: string, error?: Error) => StreamPart[];
};

/**
 * The kind of streamed block a turn can have open: `agy`'s answer or its thoughts.
 */
export type BlockKind = 'text' | 'reasoning';

/**
 * The text or reasoning block a turn is streaming into; deltas of another kind close it first.
 */
export type OpenBlock = {
  /**
   * Whether it holds the answer (`text`) or the thoughts (`reasoning`).
   */
  readonly kind: BlockKind;
  /**
   * The block's stream ID, unique in the turn (`text-1`, `reasoning-2`).
   */
  readonly id: string;
};

/**
 * What a turn knows about one of `agy`'s tool calls.
 */
export type ToolState = {
  /**
   * The ACP ID shared by the initial call, its updates and the streamed result.
   */
  readonly toolCallId: string;
  /**
   * The name sent on the call, also used on results even when the ACP update omits the name.
   */
  readonly name: string;
  /**
   * Whether the display adapter recognized the initial call's name and arguments.
   */
  readonly mapped: boolean;
  /**
   * The latest ACP content for this call. Absent until supplied; an empty array clears earlier content.
   */
  content?: ToolCallContent[];
  /**
   * The latest raw result supplied by ACP, absent until reported. The display adapter parses it at settlement.
   */
  rawOutput?: unknown;
};

/**
 * The token usage of the AI SDK `finish` part, the shape OpenCode records per message.
 */
export type FinishUsage = Extract<StreamPart, { type: 'finish' }>['usage'];

/**
 * The token counts `agy` returns with each turn in `PromptResponse.usage` (unstable in ACP, so absent from the stable
 * SDK types), once validated. Verified with agy 1.5.16: the counts are per turn and add up to `totalTokens`.
 */
export type TurnUsage = {
  /**
   * Input tokens not read from the cache: `agy` counts cache reads apart.
   */
  readonly inputTokens: number;
  /**
   * Output tokens, thoughts included.
   */
  readonly outputTokens: number;
  /**
   * The thought tokens within `outputTokens`; `undefined` when `agy` does not report them.
   */
  readonly thoughtTokens: number | undefined;
  /**
   * Input tokens read from the cache; `undefined` when not reported.
   */
  readonly cachedReadTokens: number | undefined;
  /**
   * Input tokens written to the cache; `undefined` when not reported.
   */
  readonly cachedWriteTokens: number | undefined;
};
