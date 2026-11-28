import { MAX_SAVED_SESSIONS } from './sessions.types.ts';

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

function trim(sessions: Map<string, string>): void {
  while (sessions.size > MAX_SAVED_SESSIONS) {
    const oldest = sessions.keys().next().value;

    if (oldest === undefined) {
      break;
    }

    sessions.delete(oldest);
  }
}
