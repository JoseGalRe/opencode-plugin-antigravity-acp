import { isConversationMessage } from '../prompt/prompt.ts';
import { storedToolResult } from '../tools/tools.ts';

import { MAX_SAVED_SESSIONS } from './sessions.types.ts';

import type { PromptMessage } from '../ai-sdk/ai-sdk.types.ts';
import type { HeldFile, UserPart } from '../prompt/prompt.types.ts';
import type { BridgeToolResult } from '../tools/tools.types.ts';
import type { AgyTurnRef, ForkBoundary, SavedSession, SessionMessageRef, StoredMessage } from './sessions.types.ts';

/**
 * The stored message kinds OpenCode sends the model as user input: the user's own messages, and the text it adds for
 * them (quotes, background results, activated skills).
 */
const INPUT_KINDS: ReadonlySet<string> = new Set(['user', 'synthetic', 'skill']);

/**
 * Reads a saved OpenCode-to-ACP session mapping from plugin storage, ignoring malformed entries.
 *
 * @param value The stored JSON, or `undefined` when nothing was saved.
 *
 * @returns The ACP ID or pending rewind for each saved OpenCode session.
 */
export function parseSessionMapping(value: unknown): Map<string, SavedSession> {
  const sessions = new Map<string, SavedSession>();

  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return sessions;
  }

  for (const [sessionID, stored] of Object.entries(value)) {
    const target = typeof stored === 'string' ? stored : toTurnRef(stored);

    if (sessionID && target) {
      sessions.set(sessionID, target);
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
 * @param target The ACP session ID `agy` returned or the retained turn after a rewind.
 *
 * @returns `true` when the mapping changed and should be written to storage.
 */
export function rememberSession(sessions: Map<string, SavedSession>, sessionID: string, target: SavedSession): boolean {
  const previous = sessions.get(sessionID);

  sessions.delete(sessionID);
  sessions.set(sessionID, target);
  trim(sessions);

  return previous !== target;
}

/**
 * Whether a fork copied its parent's whole conversation: no user or assistant message of the parent comes after the
 * cut. Such a fork continues the parent's `agy` conversation whole; one cut earlier needs a `forkPoint`, or it would
 * bring back turns the user left out.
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
 * Where to cut `agy`'s conversation for a fork that left out the parent's later turns. The cut must fall between
 * turns: the first user or assistant message left out is a user message, so no turn is split. The fork then
 * continues from the last kept assistant message whose `native` is an `AgyTurnRef`, the end of the last `agy` turn it
 * kept.
 *
 * @param messages The parent's messages in order, as `ctx.session.context` returns them.
 * @param boundary Where OpenCode cut the copy.
 *
 * @returns The turn to cut after; `undefined` when the copy is whole, splits a turn, keeps no `agy` turn, or the cut is
 * not among `messages`.
 */
export function forkPoint(messages: readonly SessionMessageRef[], boundary: ForkBoundary): AgyTurnRef | undefined {
  const index = messages.findIndex((message) => message.id === boundary.messageID);

  if (index === -1) {
    return undefined;
  }

  const cut = boundary.type === 'through' ? index + 1 : index;
  const next = messages.slice(cut).find((message) => message.type === 'user' || message.type === 'assistant');

  if (next?.type !== 'user') {
    return undefined;
  }

  for (const message of messages.slice(0, cut).toReversed()) {
    const ref = message.type === 'assistant' ? toTurnRef(message.native) : undefined;

    if (ref) {
      return ref;
    }
  }

  return undefined;
}

/**
 * After a committed rewind OpenCode has already removed the boundary and later messages. Ignore the replacement
 * prompt, which can already be in the inbox, and use only the last retained assistant's own cut.
 *
 * @param messages The remaining OpenCode context.
 * @returns A safe ACP fork point or `undefined` to start fresh.
 */
export function rewindPoint(messages: readonly SessionMessageRef[]): AgyTurnRef | undefined {
  return toTurnRef(messages.findLast((message) => message.type === 'assistant')?.native);
}

function toTurnRef(value: unknown): AgyTurnRef | undefined {
  if (value === null || typeof value !== 'object') {
    return undefined;
  }

  const sessionId: unknown = Reflect.get(value, 'sessionId');
  const messageId: unknown = Reflect.get(value, 'messageId');

  return typeof sessionId === 'string' && sessionId.length > 0 && typeof messageId === 'string' && messageId.length > 0
    ? { sessionId, messageId }
    : undefined;
}

/**
 * The user's input that no assistant message answers yet, as one prompt message: the `user` messages (their text and
 * files) and the text OpenCode added for them (`synthetic`, `skill`) after the session's last assistant message.
 *
 * Read before OpenCode compacts the session on its own: the compaction folds the message that started it into the
 * checkpoint's `<recent-context>` as text (OpenCode 2.5.1), and the plugin sends no checkpoint to `agy`, so without it
 * the next model call would bring `agy` no input.
 *
 * @param messages The session's messages or the inputs delivered since its last step, oldest first.
 *
 * @returns The input, or `undefined` when the last assistant message has no user input after it.
 */
export function pendingInputOf(messages: readonly StoredMessage[]): PromptMessage | undefined {
  let hasUserInput = false;

  const content: UserPart[] = [];

  const start = messages.findLastIndex((message) => message.type === 'assistant') + 1;

  for (const message of messages.slice(start)) {
    // OpenCode presents all three input kinds as user messages. Recovery bypasses the context hook.
    if (!INPUT_KINDS.has(message.type) || !isConversationMessage({ role: 'user', metadata: message.metadata })) {
      continue;
    }

    const before = content.length;

    for (const skill of message.skills ?? []) {
      if (skill.text) {
        content.push({ type: 'text', text: skill.text });
      }
    }

    if (message.text) {
      content.push({ type: 'text', text: message.text });
    }

    for (const file of message.files ?? []) {
      content.push({
        type: 'file',
        data: file.data,
        mediaType: file.mime,
        ...(file.name === undefined ? {} : { filename: file.name }),
      });
    }

    // A synthetic continuation or a background result alone must never start a new ACP turn.
    hasUserInput ||= message.type === 'user' && content.length > before;
  }

  return hasUserInput ? { role: 'user', content } : undefined;
}

/**
 * The completed or failed results of bridged tools from the session's last assistant message, filtered to calls the
 * parked turn is still awaiting. Used when an automatic compaction runs between a `tool-calls` step and the resuming
 * model call, folding those results into `<conversation-checkpoint>`.
 *
 * @param messages The session's messages, oldest first, as `ctx.session.context` returns them.
 * @param isPending Whether the parked turn still expects a result for a given tool call ID.
 *
 * @returns The matching results in part order; empty when the last assistant message has none.
 */
export function pendingToolResultsOf(
  messages: readonly StoredMessage[],
  isPending: (toolCallId: string) => boolean,
): BridgeToolResult[] {
  const last = messages.findLast((message) => message.type === 'assistant');

  const results: BridgeToolResult[] = [];

  for (const part of last?.content ?? []) {
    if (part.type !== 'tool' || part.executed || !isPending(part.id)) {
      continue;
    }

    if (part.state.status === 'completed') {
      results.push({ toolCallId: part.id, result: storedToolResult(part.state.content) });
    } else if (part.state.status === 'error') {
      results.push({ toolCallId: part.id, result: storedToolResult(part.state.content, part.state.error) });
    }
  }

  return results;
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

function trim(sessions: Map<string, SavedSession>): void {
  for (const oldest of sessions.keys()) {
    if (sessions.size <= MAX_SAVED_SESSIONS) {
      return;
    }

    sessions.delete(oldest);
  }
}
