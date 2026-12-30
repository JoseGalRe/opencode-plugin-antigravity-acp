import type { StoredToolContent, StoredToolError } from '../tools/tools.types.ts';

/**
 * Maximum number of OpenCode-to-ACP session ID mappings kept in plugin storage.
 */
export const MAX_SAVED_SESSIONS: number = 200;

/**
 * A conversation to resume (its ACP ID), or a committed rewind to fork before the next turn. Older plugin
 * versions ignore the object form rather than resuming the discarded conversation.
 */
export type SavedSession = string | AgyTurnRef;

/**
 * Where OpenCode cut a forked session's copy of its parent, as `session.forked` reports it.
 */
export type ForkBoundary = {
  /**
   * `through`: the copy ends with the message; `before`: it ends just before it.
   */
  readonly type: 'before' | 'through';
  /**
   * The parent's message the cut is at.
   */
  readonly messageID: string;
};

/**
 * Where an `agy` turn ends in `agy`'s conversation: the turn's ACP session and the `messageId` of one of its message
 * chunks (`step-3`, agy 1.5.28). The turn translator puts it in the `finish` part's `providerMetadata.antigravity`,
 * OpenCode keeps it as the assistant message's `native` and copies it into forks, and a fork cut after that message
 * starts with a `session/fork` cut after the turn.
 */
export type AgyTurnRef = {
  /**
   * The ACP session the turn ran in.
   */
  readonly sessionId: string;
  /**
   * The `messageId` `agy` gave the turn's latest message chunk; `agy` cuts a fork after the turn holding it.
   */
  readonly messageId: string;
};

/**
 * One message of a session, as much of it as telling turns apart needs.
 */
export type SessionMessageRef = {
  /**
   * The message ID.
   */
  readonly id: string;
  /**
   * The message kind (`user`, `assistant`, `compaction`, `model-switched`, …).
   */
  readonly type: string;
  /**
   * What the provider asked OpenCode to keep with an assistant message: an `antigravity` turn's `AgyTurnRef`;
   * `undefined` for other kinds, other providers and turns that ended without one.
   */
  readonly native?: unknown;
};

/**
 * A file OpenCode stored with a user message, as much of it as reading it back needs.
 */
export type StoredFile = {
  /**
   * The file's bytes in base64. OpenCode stores them for a `uri` file too, read from its path when it was sent.
   */
  readonly data: string;
  /**
   * Its media type (`video/mp4`).
   */
  readonly mime: string;
  /**
   * Its name (`clip.mp4`); `undefined` when it has none.
   */
  readonly name?: string | undefined;
  /**
   * Where the file came from: `inline` in the prompt, or `uri` for a `file://` path OpenCode read; `data` holds its
   * bytes either way.
   */
  readonly source: {
    /**
     * `inline` or `uri`.
     */
    readonly type: string;
  };
};

/**
 * One message of a session, as much of it as reading a user message back needs.
 */
export type StoredMessage = {
  /**
   * The message kind (`user`, `assistant`, …).
   */
  readonly type: string;
  /**
   * OpenCode's message metadata, when present. Identifies automations and instruction notices during recovery.
   */
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
  /**
   * What the user wrote, for `user` messages, or the text OpenCode added for them (`synthetic`, `skill`); `undefined`
   * for other kinds.
   */
  readonly text?: string | undefined;
  /**
   * Skills attached directly to a user message, in prompt order. Omitted for messages without attachments.
   */
  readonly skills?:
    | readonly {
        /**
         * Instructions OpenCode resolved for the skill, omitted for another mention of the same skill.
         */
        readonly text?: string | undefined;
      }[]
    | undefined;
  /**
   * The files attached to a user message; `undefined` for other kinds and for a message without files.
   */
  readonly files?: readonly StoredFile[] | undefined;
  /**
   * The stored content parts of an assistant message (`ctx.session.context`); `undefined` for other message kinds.
   */
  readonly content?: readonly StoredAssistantPart[] | undefined;
};

/**
 * One stored part of an assistant message (`ctx.session.context`): only settled `tool` parts are read when recovering
 * bridged tool results across an automatic compaction; text, reasoning and unsettled tools are skipped.
 */
export type StoredAssistantPart =
  | {
      /**
       * A tool call part of an assistant message.
       */
      readonly type: 'tool';
      /**
       * The tool call ID (`opencode-…` for bridged calls).
       */
      readonly id: string;
      /**
       * `true` when the provider executed the tool itself; `false` or omitted when OpenCode executed it.
       */
      readonly executed?: boolean | undefined;
      /**
       * The tool call's stored execution state.
       */
      readonly state:
        | {
            /**
             * The tool finished with output content.
             */
            readonly status: 'completed';
            /**
             * The tool's output items.
             */
            readonly content: readonly StoredToolContent[];
          }
        | {
            /**
             * The tool failed with a structured error.
             */
            readonly status: 'error';
            /**
             * The failure recorded by OpenCode.
             */
            readonly error: StoredToolError;
            /**
             * Partial output items recorded before the failure, when any.
             */
            readonly content?: readonly StoredToolContent[] | undefined;
          }
        | {
            /**
             * Any non-terminal tool state (`streaming`, `running`), ignored during recovery.
             */
            readonly status: 'streaming' | 'running';
          };
    }
  | {
      /**
       * Text or reasoning parts of an assistant message, ignored during tool result recovery.
       */
      readonly type: 'text' | 'reasoning';
    };
