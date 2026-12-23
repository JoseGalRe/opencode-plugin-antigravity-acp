import { PROVIDER_ID } from '../models/models.types.ts';

import type { FinishReason, StreamPart } from '../ai-sdk/ai-sdk.types.ts';
import type { AgyTurnRef } from '../sessions/sessions.types.ts';
import type { BlockKind, FinishUsage, OpenBlock, ToolResult, ToolState, TurnTranslator, TurnUsage } from './turn.types.ts';
import type {
  PromptResponse,
  SessionUpdate,
  StopReason,
  ToolCall,
  ToolCallContent,
  ToolCallUpdate,
} from '@agentclientprotocol/sdk';

const FINISH_REASONS: Readonly<Record<StopReason, FinishReason['unified']>> = {
  end_turn: 'stop',
  max_tokens: 'length',
  max_turn_requests: 'length',
  refusal: 'content-filter',
  cancelled: 'other',
};

/**
 * The result of one of `agy`'s calls that OpenCode runs in its place (`handOver`).
 */
const HANDED_OVER = 'Asked in OpenCode: the answer follows there.';

/**
 * The result of one of `agy`'s calls still running when OpenCode had to take the step's bridged calls (`release`).
 */
const STILL_RUNNING = 'Still running in agy: its result goes to agy, not to this step.';

/**
 * The error of a cancelled turn when nobody in the plugin cancelled it.
 */
const CANCELLED_BY_AGY = 'agy cancelled the turn without giving a reason.';

/**
 * Creates the translator for one turn.
 *
 * @param isBridged Tells `agy`'s calls to the bridge by their tool name (`mcp_opencode_skill`); those are not
 * streamed. By default none is.
 * @param agySessionId The ACP session the turn runs in: with it, `finish` names where the turn ends in `agy`'s
 * conversation. Without it, `finish` names nothing.
 *
 * @returns A translator with no open block and no tool calls.
 */
export function createTurnTranslator(
  isBridged: (name: string | null | undefined) => boolean = () => false,
  agySessionId?: string,
): TurnTranslator {
  const tools = new Map<string, ToolState>();

  // `agy`'s calls to the bridge, and its calls handed over to OpenCode: OpenCode shows the tool call it runs itself, so
  // they are not streamed.
  const bridged = new Set<string>();

  // Why OpenCode refused the permission for one of `agy`'s calls, by its ID, until the call settles.
  const refusals = new Map<string, string>();

  let open: OpenBlock | undefined;
  let blocks = 0;
  let contextTokens: number | undefined;
  let previousUsage: FinishUsage | undefined;
  let awaitingContinuation = false;

  // The `messageId` of the turn's latest message chunk (`step-3`, agy 1.5.28): a fork cut there keeps this turn.
  let messageId: string | undefined;

  function learnMessageId(update: SessionUpdate): void {
    const value: unknown = 'messageId' in update ? update.messageId : undefined;

    if (typeof value === 'string' && value.length > 0) {
      messageId = value;
    }
  }

  function turnEnd(): AgyTurnRef | undefined {
    return agySessionId !== undefined && messageId !== undefined ? { sessionId: agySessionId, messageId } : undefined;
  }

  function close(): StreamPart[] {
    if (!open) {
      return [];
    }

    const { kind, id } = open;

    open = undefined;

    return [kind === 'text' ? { type: 'text-end', id } : { type: 'reasoning-end', id }];
  }

  function delta(kind: BlockKind, text: string): StreamPart[] {
    const parts: StreamPart[] = [];

    if (open?.kind !== kind) {
      parts.push(...close());
      blocks += 1;
      open = { kind, id: `${kind}-${blocks}` };
      parts.push(kind === 'text' ? { type: 'text-start', id: open.id } : { type: 'reasoning-start', id: open.id });
    }

    const { id } = open;

    parts.push(kind === 'text' ? { type: 'text-delta', id, delta: text } : { type: 'reasoning-delta', id, delta: text });

    return parts;
  }

  function toolCall(call: ToolCall | ToolCallUpdate): StreamPart[] {
    const name = call.name ?? call.kind ?? 'tool';
    const title = call.title ?? name;

    tools.set(call.toolCallId, { name, title, settled: false });

    return [
      ...close(),
      {
        type: 'tool-call',
        toolCallId: call.toolCallId,
        toolName: name,
        input: JSON.stringify(withSummary(toolInput(title, call.rawInput), call.title)),
        providerExecuted: true,
        dynamic: true,
      },
    ];
  }

  function toolResult(toolCallId: string, result: ToolResult, isError: boolean): StreamPart[] {
    const tool = tools.get(toolCallId);

    if (!tool || tool.settled) {
      return [];
    }

    tool.settled = true;

    return [{ type: 'tool-result', toolCallId, toolName: tool.name, result, isError, dynamic: true }];
  }

  function settle(call: ToolCall | ToolCallUpdate): StreamPart[] {
    if (call.status !== 'completed' && call.status !== 'failed') {
      return [];
    }

    const output = outputOf(call);
    const refusal = refusals.get(call.toolCallId);

    refusals.delete(call.toolCallId);

    if (call.status === 'failed' && refusal !== undefined) {
      const reason = `OpenCode refused this call: ${refusal}`;

      return toolResult(call.toolCallId, { output: output ? `${reason}\n\n${output}` : reason }, true);
    }

    return toolResult(call.toolCallId, { output }, call.status === 'failed');
  }

  return {
    update: (update) => {
      // Without a new message ID, a cut at the failed answer would silently drop the continuation.
      if (
        awaitingContinuation &&
        (update.sessionUpdate === 'agent_message_chunk' ||
          update.sessionUpdate === 'agent_thought_chunk' ||
          update.sessionUpdate === 'tool_call' ||
          update.sessionUpdate === 'tool_call_update')
      ) {
        messageId = undefined;
        awaitingContinuation = false;
      }

      switch (update.sessionUpdate) {
        case 'agent_message_chunk': {
          learnMessageId(update);

          return update.content.type === 'text' ? delta('text', update.content.text) : [];
        }

        case 'agent_thought_chunk': {
          learnMessageId(update);

          return update.content.type === 'text' ? delta('reasoning', update.content.text) : [];
        }

        case 'tool_call': {
          if (bridged.has(update.toolCallId) || isBridged(update.name)) {
            bridged.add(update.toolCallId);

            return [];
          }

          return [...toolCall(update), ...settle(update)];
        }

        case 'tool_call_update': {
          if (bridged.has(update.toolCallId) || isBridged(update.name)) {
            bridged.add(update.toolCallId);

            return [];
          }

          const known = tools.get(update.toolCallId);

          if (known && update.title) {
            known.title = update.title;
          }

          return [...(known ? [] : toolCall(update)), ...settle(update)];
        }

        case 'usage_update': {
          contextTokens = update.used;

          return [];
        }

        default: {
          return [];
        }
      }
    },
    unsettled: () => {
      return [...tools.values()].some((tool) => !tool.settled);
    },
    release: () => {
      const parts: StreamPart[] = [];

      for (const toolCallId of tools.keys()) {
        parts.push(...toolResult(toolCallId, { output: STILL_RUNNING }, false));
      }

      return parts;
    },
    refuse: (toolCallId, reason) => {
      refusals.set(toolCallId, reason);
    },
    bridgeCall: (toolCallId, toolName, input) => {
      return [...close(), { type: 'tool-call', toolCallId, toolName, input }];
    },
    handOver: (toolCallId) => {
      bridged.add(toolCallId);

      return toolResult(toolCallId, { output: HANDED_OVER }, false);
    },
    park: () => {
      const usage = usageOf(undefined, contextTokens ?? 0);

      return [...close(), { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage }];
    },
    beginContinuation: (response) => {
      previousUsage = usageOf(readTurnUsage(response), contextTokens);
      contextTokens = undefined;
      awaitingContinuation = true;

      return delta('text', '\n\nContinuing once after the Antigravity 404…\n\n');
    },
    finish: (response, cause, error) => {
      const parts = close();
      const stopReason = cause === undefined ? response.stopReason : 'cancelled';
      const end = turnEnd();
      const counts = readTurnUsage(response);
      const usage = previousUsage && !counts && contextTokens === undefined ? previousUsage : usageOf(counts, contextTokens);

      for (const toolCallId of tools.keys()) {
        parts.push(...toolResult(toolCallId, { output: `Not finished: the turn ended (${stopReason}).` }, true));
      }

      // OpenCode reads through the end of the stream. A failed step gets its usage and fork point only from
      // `finish`; the subsequent `error` fails the stream before OpenCode can classify `other` as an unknown finish.
      if (stopReason !== 'cancelled' || end || usage.inputTokens.total !== undefined) {
        parts.push({
          type: 'finish',
          finishReason: { unified: error && !cause ? 'error' : FINISH_REASONS[stopReason], raw: stopReason },
          usage,
          ...(end === undefined ? {} : { providerMetadata: { [PROVIDER_ID]: { ...end } } }),
        });
      }

      if (stopReason === 'cancelled') {
        parts.push({ type: 'error', error: new Error(cause ?? CANCELLED_BY_AGY) });
      } else if (error) {
        parts.push({ type: 'error', error });
      }

      return parts;
    },
  };
}

/**
 * Builds the AI SDK usage OpenCode records. OpenCode 2.4.1 counts a message's input from `inputTokens.noCache`, not
 * from `total`, so every count goes where it reads it.
 *
 * On multi-step turns (with tool calls), `agy`'s `PromptResponse.usage` sums every internal model call, which can
 * exceed the context window, while `usage_update.used` (`contextTokens`) is the current context occupancy. When the
 * turn's summed counts exceed `contextTokens`, report `contextTokens` so OpenCode's context percentage stays accurate.
 *
 * @param usage The turn's counts from `agy`, when it sent them.
 * @param contextTokens The context used, from the turn's last `usage_update`: the input when there are no counts, and
 * the ceiling when `usage` is a multi-step sum.
 */
function usageOf(usage: TurnUsage | undefined, contextTokens: number | undefined): FinishUsage {
  if (!usage) {
    return {
      inputTokens: { total: contextTokens, noCache: contextTokens, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: undefined, text: undefined, reasoning: undefined },
    };
  }

  const { inputTokens, outputTokens, thoughtTokens, cachedReadTokens, cachedWriteTokens } = usage;
  const inputTotal = inputTokens + (cachedReadTokens ?? 0) + (cachedWriteTokens ?? 0);

  if (contextTokens !== undefined && inputTotal + outputTokens > contextTokens) {
    if (outputTokens > contextTokens) {
      return {
        inputTokens: scaledInput(contextTokens, inputTotal, cachedReadTokens, cachedWriteTokens),
        outputTokens: { total: undefined, text: undefined, reasoning: undefined },
      };
    }

    const input = contextTokens - outputTokens;

    return {
      inputTokens: scaledInput(input, inputTotal, cachedReadTokens, cachedWriteTokens),
      outputTokens: {
        total: outputTokens,
        text: thoughtTokens === undefined ? outputTokens : Math.max(0, outputTokens - thoughtTokens),
        reasoning: thoughtTokens,
      },
    };
  }

  return {
    inputTokens: {
      total: inputTotal,
      noCache: inputTokens,
      cacheRead: cachedReadTokens,
      cacheWrite: cachedWriteTokens,
    },
    outputTokens: {
      total: outputTokens,
      text: thoughtTokens === undefined ? outputTokens : Math.max(0, outputTokens - thoughtTokens),
      reasoning: thoughtTokens,
    },
  };
}

function scaledInput(
  budget: number,
  inputTotal: number,
  cachedReadTokens: number | undefined,
  cachedWriteTokens: number | undefined,
): FinishUsage['inputTokens'] {
  if (inputTotal === 0) {
    return { total: budget, noCache: budget, cacheRead: undefined, cacheWrite: undefined };
  }

  const cacheRead = cachedReadTokens === undefined ? undefined : Math.round((budget * cachedReadTokens) / inputTotal);
  const cacheReadCount = cacheRead ?? 0;

  const cacheWrite =
    cachedWriteTokens === undefined
      ? undefined
      : Math.min(budget - cacheReadCount, Math.round((budget * cachedWriteTokens) / inputTotal));

  const noCache = budget - cacheReadCount - (cacheWrite ?? 0);

  return { total: budget, noCache, cacheRead, cacheWrite };
}

function readTurnUsage(response: PromptResponse): TurnUsage | undefined {
  const usage: unknown = 'usage' in response ? response.usage : undefined;

  if (usage === null || typeof usage !== 'object') {
    return undefined;
  }

  const count = (key: string): number | undefined => {
    const value: unknown = key in usage ? Reflect.get(usage, key) : undefined;

    return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
  };

  const inputTokens = count('inputTokens');
  const outputTokens = count('outputTokens');

  if (inputTokens === undefined || outputTokens === undefined) {
    return undefined;
  }

  return {
    inputTokens,
    outputTokens,
    thoughtTokens: count('thoughtTokens'),
    cachedReadTokens: count('cachedReadTokens'),
    cachedWriteTokens: count('cachedWriteTokens'),
  };
}

function toolInput(title: string, rawInput: unknown): Record<string, unknown> {
  if (rawInput !== null && typeof rawInput === 'object' && !Array.isArray(rawInput)) {
    return { title, ...rawInput };
  }

  return rawInput === undefined ? { title } : { title, input: rawInput };
}

/**
 * Adds the keys OpenCode's clients read to summarize a call they do not know: `path` from `agy`'s `Path`, otherwise
 * `description` from the call's title (for `run_command`, its command line). `agy`'s own keys stay as they are, and an
 * input that already has `path` or `description` is left alone.
 *
 * @param input The call's input, with `title`.
 * @param title The title `agy` gave the call, if any; without it no `description` is added.
 */
function withSummary(input: Record<string, unknown>, title: string | null | undefined): Record<string, unknown> {
  if ('path' in input || 'description' in input) {
    return input;
  }

  const path = input['Path'];

  if (typeof path === 'string') {
    return { ...input, path };
  }

  return title ? { ...input, description: title } : input;
}

function outputOf(call: ToolCall | ToolCallUpdate): string {
  const output = (call.content ?? []).map(describeContent).filter((text) => text.length > 0);

  if (output.length > 0) {
    return output.join('\n\n');
  }

  if (typeof call.rawOutput === 'string') {
    return call.rawOutput;
  }

  return call.rawOutput === undefined ? '' : JSON.stringify(call.rawOutput);
}

function describeContent(content: ToolCallContent): string {
  switch (content.type) {
    case 'content': {
      return content.content.type === 'text' ? content.content.text : `[${content.content.type}]`;
    }

    case 'diff': {
      return `${content.oldText == null ? 'Created' : 'Edited'} ${content.path}`;
    }

    case 'terminal': {
      return `[terminal ${content.terminalId}]`;
    }

    default: {
      // A subagent session reference: nothing to show in the result.
      return '';
    }
  }
}
