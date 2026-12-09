/**
 * Maximum number of OpenCode-to-ACP session ID mappings kept in plugin storage.
 */
export const MAX_SAVED_SESSIONS: number = 200;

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
};
