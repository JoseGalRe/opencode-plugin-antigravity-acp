import type { CompactionRecovery } from '../../opencode/language-model/language-model.types.ts';
import type { Plugin } from '@opencode/plugin';

/**
 * One compaction recovery entry, shared by its start event and the foreground hook if it runs. A late read can only
 * update that compaction, never a newer one or a session that has already consumed or discarded its recovery.
 */
export type PendingInput = {
  /**
   * What the follow-up checkpoint-only model call should do: replay user input, resume a parked turn with its tool
   * results, or end cleanly after manual compaction closed the parked turn. Undefined when nothing needs recovery.
   */
  recovery: CompactionRecovery | undefined;
};

/**
 * A session's messages, as `ctx.session.context` returns them; the title is taken from the first user message.
 */
export type SessionMessages = Awaited<ReturnType<Plugin.Context['session']['context']>>;
