import { allowsModel } from '../models/models.ts';
import { MODEL_OPTION_ID, PROVIDER_ID, THOUGHT_LEVEL_OPTION_ID } from '../models/models.types.ts';
import { backgroundCommand, hasCheckpoint, toAcpPrompt } from '../prompt/prompt.ts';
import { bridgeableTools, toolResultsOf } from '../tools/tools.ts';

import { SESSION_HEADER, VARIANT_HEADER } from './language-model.types.ts';

import type { CallOptions, LanguageModel, StreamPart, StreamResult } from '../ai-sdk/ai-sdk.types.ts';
import type { HeldFiles } from '../prompt/prompt.types.ts';
import type { RunTurn } from '../turn-runner/turn-runner.types.ts';
import type { LanguageModelContext } from './language-model.types.ts';
import type { ContentBlock, PromptResponse, SessionUpdate } from '@agentclientprotocol/sdk';

/**
 * Local reply for the checkpoint-only follow-up step OpenCode runs after a manual compaction closes a parked turn.
 * Emitting visible text avoids OpenCode's empty-response continuation nudge without calling `agy`.
 */
const COMPACTION_SETTLED_TEXT = 'Compacted the conversation; the previous turn stopped here. Send a message to continue.';
/**
 * Only the exact diagnostic in the report is eligible for a continuation. A 404 alone says nothing about
 * whether the resource will become available again.
 */
const NOT_FOUND = '⚠ NOT_FOUND (code 404): Requested entity was not found.';

/**
 * `agy acp` 1.6.2 emits terminal errors as a single `agent_message_chunk` (`\n⚠ %s\n`, bare U+26A0) with its own
 * `messageId` right before `end_turn`. Cap length to avoid retaining long text.
 */
const WARNING_LIMIT = 1_024;
const WARNING_CHUNK = /^\n(⚠ [^\r\n]+)\n$/;

/**
 * Creates the AI SDK language model OpenCode streams one `agy` model through. A `doStream` call with new user input
 * starts a turn of the ACP session that belongs to the OpenCode session in its headers; one that brings back the
 * results of OpenCode tools `agy` called through the bridge continues the parked turn.
 *
 * @param modelId The `agy` model value (`gemini-4-neon`), selected on the session before each turn.
 * @param context The runtime and the directory sessions work in.
 *
 * @returns The language model for the `aisdk` `language` hook.
 */
export function createLanguageModel(modelId: string, context: LanguageModelContext): LanguageModel {
  async function doStream(options: CallOptions): Promise<StreamResult> {
    // The catalog lists only the allowed models; this stops one named by hand (`antigravity/claude-…` in the config).
    if (!allowsModel(context.models ?? 'gemini', modelId)) {
      throw new Error(
        `The antigravity plugin runs only Gemini models unless its \`models\` option is "all"; ${modelId} is not one`,
      );
    }

    const sessionID = header(options.headers, SESSION_HEADER);

    if (!sessionID) {
      throw new Error(`Antigravity needs the OpenCode session; the ${SESSION_HEADER} header is missing`);
    }

    // The audio and video OpenCode refused for this model, read back from the user's message it stored.
    const heldFilesOfTurn: HeldFiles = () => context.heldFiles?.(sessionID) ?? Promise.resolve([]);

    const sent = await toAcpPrompt(options.prompt, context.stageFile, context.runtime.embedsMedia, heldFilesOfTurn);
    const results = sent.length === 0 && context.tools ? toolResultsOf(options.prompt) : [];

    // Only a call that brings nothing but a checkpoint waits: OpenCode's compaction events may not have reached the
    // plugin yet when it applied a summary prepared in the background.
    const checkpointOnly = sent.length === 0 && results.length === 0 && hasCheckpoint(options.prompt);
    const pending = await context.takeCompactionRecovery?.(sessionID, checkpointOnly);

    const recoveredResults = checkpointOnly && context.tools && pending?.kind === 'tool-results' ? pending.results : [];
    const toolResults = results.length > 0 ? results : recoveredResults;

    if (toolResults.length > 0) {
      // No new user input: the model call that brings back the results of the tools a parked turn asked for.
      return { stream: context.runtime.turns.resume(sessionID, toolResults, options.abortSignal) };
    }

    if (checkpointOnly && pending?.kind === 'settled') {
      // A manual compaction already closed the parked turn; finish OpenCode's follow-up step locally.
      return { stream: settledCompactionStream() };
    }

    // Right after OpenCode compacted on its own, the input that started this call is only in the checkpoint.
    const prompt =
      sent.length === 0 && pending?.kind === 'input'
        ? await toAcpPrompt([pending.message], context.stageFile, context.runtime.embedsMedia)
        : sent;

    if (prompt.length === 0) {
      throw new Error('Antigravity runs a turn only for new user input; this request has none');
    }

    const command = backgroundCommand(prompt);

    if (command) {
      throw new Error(
        `Antigravity's /${command} runs outside your turn, so it does not run from OpenCode. Write the request without the leading /${command}.`,
      );
    }

    const savedId = context.savedSessionId?.(sessionID);
    const tools = context.tools ? bridgeableTools(options.tools, context.excludedTool) : [];

    const session = await context.runtime.session(
      sessionID,
      context.directory,
      context.requestPermission,
      savedId,
      tools,
      context.toolRegistry,
      context.forkSource?.(sessionID),
    );

    context.onSessionId?.(sessionID, session.id);

    // The session's previous turn, if one is still open (parked), ends first: configuring is for the new one.
    await context.runtime.turns.close(sessionID, options.abortSignal);
    await session.configure(MODEL_OPTION_ID, modelId);

    const variant = header(options.headers, VARIANT_HEADER);

    if (variant) {
      await session.configure(THOUGHT_LEVEL_OPTION_ID, variant);
    }

    const run: RunTurn = async (onUpdate, signal, beginContinuation) => {
      const send = async (blocks: readonly ContentBlock[]) => {
        let lastText: string | undefined;
        let lastMessageId: string | undefined;
        let hasText = false;

        const onTurnUpdate = (update: SessionUpdate) => {
          if (update.sessionUpdate === 'usage_update' && update.size > 0) {
            context.onContextWindow(modelId, update.size);
          }

          if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
            const id = update.messageId ?? undefined;

            if (!hasText || id !== lastMessageId) {
              hasText = true;
              lastMessageId = id;
              lastText = update.content.text;
            } else {
              lastText = undefined;
            }
          } else if (
            update.sessionUpdate === 'agent_message_chunk' ||
            update.sessionUpdate === 'agent_thought_chunk' ||
            update.sessionUpdate === 'tool_call' ||
            update.sessionUpdate === 'tool_call_update'
          ) {
            hasText = false;
            lastMessageId = undefined;
            lastText = undefined;
          }

          onUpdate(update);
        };

        const response = await session.prompt(blocks, onTurnUpdate, signal);
        const warning = terminalWarning(response, lastText, prompt);

        return warning ? { response, error: new Error(warning) } : response;
      };

      const first = await send(prompt);

      try {
        if (
          'stopReason' in first ||
          !context.autoRetry ||
          first.error.message !== NOT_FOUND ||
          !beginContinuation(first.response)
        ) {
          return first;
        }

        try {
          return await send([{ type: 'text', text: 'continue' }]);
        } catch (error: unknown) {
          // The translator already saved the first response's usage. Keep it separate from newer usage updates.
          return {
            response: { stopReason: first.response.stopReason },
            error: error instanceof Error ? error : new Error(String(error)),
          };
        }
      } finally {
        context.onTurnEnd?.(sessionID, session);
      }
    };

    const stream = await context.runtime.turns.start(sessionID, run, options.abortSignal, session.id);

    return { stream };
  }

  return {
    specificationVersion: 'v3',
    provider: PROVIDER_ID,
    modelId,
    supportedUrls: {},
    doGenerate: () => Promise.reject(new Error('Antigravity models stream their turns; use doStream')),
    doStream,
  };
}

function terminalWarning(
  response: PromptResponse,
  lastText: string | undefined,
  prompt: readonly ContentBlock[],
): string | undefined {
  if (response.stopReason !== 'end_turn' || lastText === undefined) {
    return undefined;
  }

  const warning = WARNING_CHUNK.exec(lastText)?.[1];

  if (!warning || warning.length > WARNING_LIMIT) {
    return undefined;
  }

  // A model can quote a diagnostic verbatim, complete with end_turn. Check text split across prompt parts too.
  const supplied = prompt.map((block) => {
    if (block.type === 'resource' && 'text' in block.resource) {
      return block.resource.text;
    }

    return block.type === 'text' ? block.text : '';
  });

  return supplied.join('').includes(warning) ? undefined : warning;
}

function settledCompactionStream(): ReadableStream<StreamPart> {
  return new ReadableStream<StreamPart>({
    start: (controller) => {
      controller.enqueue({ type: 'stream-start', warnings: [] });
      controller.enqueue({ type: 'text-start', id: 'text-1' });
      controller.enqueue({ type: 'text-delta', id: 'text-1', delta: COMPACTION_SETTLED_TEXT });
      controller.enqueue({ type: 'text-end', id: 'text-1' });
      controller.enqueue({
        type: 'finish',
        finishReason: { unified: 'stop', raw: 'end_turn' },
        usage: {
          inputTokens: { total: 0, noCache: 0, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: undefined, text: undefined, reasoning: undefined },
        },
      });
      controller.close();
    },
  });
}

function header(headers: CallOptions['headers'], name: string): string | undefined {
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.toLowerCase() === name && value) {
      return value;
    }
  }

  return undefined;
}
