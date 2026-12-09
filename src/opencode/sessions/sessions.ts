import { MAX_SAVED_SESSIONS } from './sessions.types.ts';

import type { HeldFile } from '../prompt/prompt.types.ts';
import type { ForkBoundary, SessionMessageRef, StoredMessage } from './sessions.types.ts';

/**
 * Reads a saved OpenCode-to-ACP session mapping from plugin storage, ignoring malformed entries.
 *
 * @param value The stored JSON, or `undefined` when nothing was saved.
 *
 * @returns A map from OpenCode session ID to `agy` ACP session ID.
 */
export function parseSessionMapping(value: unknown): Map<string, string> {
  const sessions = new Map<string, string>();

  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return sessions;
  }

  for (const [sessionID, agySessionId] of Object.entries(value)) {
    if (sessionID.length > 0 && typeof agySessionId === 'string' && agySessionId.length > 0) {
      sessions.set(sessionID, agySessionId);
    }
  }

  trim(sessions);

  return sessions;
}

/**
 * Records an OpenCode-to-ACP session ID mapping, moving it to the most recent slot and capping the map's size.
 *
 * @param sessions The mutable map held by the plugin instance.
 * @param sessionID The OpenCode session ID.
 * @param agySessionId The ACP session ID `agy` returned.
 *
 * @returns `true` when the mapping changed and should be written to storage.
 */
export function rememberSession(sessions: Map<string, string>, sessionID: string, agySessionId: string): boolean {
  const previous = sessions.get(sessionID);

  sessions.delete(sessionID);
  sessions.set(sessionID, agySessionId);
  trim(sessions);

  return previous !== agySessionId;
}

/**
 * Whether a fork copied its parent's whole conversation: no user or assistant message of the parent comes after the
 * cut. `agy` forks only whole conversations (agy 1.5.27 announces no cursors), so only such a fork can continue the
 * parent's `agy` conversation; one cut earlier would bring back turns the user left out.
 *
 * @param messages The parent's messages in order, as `ctx.session.context` returns them.
 * @param boundary Where OpenCode cut the copy.
 *
 * @returns `true` when the copy has every turn; `false` when turns were left out or the cut is not among `messages`.
 */
export function forksWholeConversation(messages: readonly SessionMessageRef[], boundary: ForkBoundary): boolean {
  const index = messages.findIndex((message) => message.id === boundary.messageID);

  if (index === -1) {
    return false;
  }

  const left = messages.slice(boundary.type === 'through' ? index + 1 : index);

  return !left.some((message) => message.type === 'user' || message.type === 'assistant');
}

/**
 * The audio and video files of a session's last user message, as OpenCode stored them: the ones OpenCode refuses to
 * hand to an `antigravity` model. OpenCode keeps a file's bytes with the message whether it came inline or from a
 * `file://` path, so both count. A file without a name or without bytes is left out.
 *
 * @param messages The session's messages, oldest first, as `ctx.session.context` returns them.
 *
 * @returns The files, in the message's order; none when the last user message has none.
 */
export function heldFilesOf(messages: readonly StoredMessage[]): HeldFile[] {
  const last = messages.findLast((message) => message.type === 'user');
  const held: HeldFile[] = [];

  for (const file of last?.files ?? []) {
    const kind = file.mime.split('/', 1)[0];

    if ((kind === 'audio' || kind === 'video') && file.name && file.data) {
      held.push({ filename: file.name, mediaType: file.mime, data: file.data });
    }
  }

  return held;
}

function trim(sessions: Map<string, string>): void {
  for (const oldest of sessions.keys()) {
    if (sessions.size <= MAX_SAVED_SESSIONS) {
      return;
    }

    sessions.delete(oldest);
  }
}
