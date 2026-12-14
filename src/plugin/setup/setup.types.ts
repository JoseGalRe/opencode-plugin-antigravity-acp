import type { PromptMessage } from '../../opencode/ai-sdk/ai-sdk.types.ts';
import type { Plugin } from '@opencode/plugin';

/**
 * One automatic compaction, shared by its start event and the foreground hook if it runs. A late read can only
 * update that compaction, never a newer one or a session that has already consumed or discarded its input.
 */
export type PendingInput = {
  /**
   * Delivered user input, replaced by the stored version in the foreground. Undefined when nothing needs replay.
   */
  message: PromptMessage | undefined;
};

/**
 * A session's messages, as `ctx.session.context` returns them; the title is taken from the first user message.
 */
export type SessionMessages = Awaited<ReturnType<Plugin.Context['session']['context']>>;
