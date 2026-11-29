import { connectAgyClient } from '../../acp/client/client.ts';
import { readCatalog } from '../../opencode/models/models.ts';
import { spawnAgy } from '../process/process.ts';

import type { AgyClient } from '../../acp/client/client.types.ts';
import type { AgyCatalog } from '../../opencode/models/models.types.ts';
import type {
  AgyConnection,
  AgyRuntime,
  AgyRuntimeOptions,
  AgySession,
  RequestPermission,
  SessionOwner,
} from './runtime.types.ts';
import type { SessionConfigOption, SessionUpdate } from '@agentclientprotocol/sdk';

/**
 * Creates the runtime. Nothing starts until the first call that needs `agy`.
 *
 * @param options How to start `agy acp` and where its diagnostics go.
 *
 * @returns The runtime.
 */
export function createAgyRuntime(options: AgyRuntimeOptions): AgyRuntime {
  // Turn listeners by ACP session ID, and the OpenCode session (with its permission handler) each belongs to.
  const listeners = new Map<string, (update: SessionUpdate) => void>();
  const owners = new Map<string, SessionOwner>();
  const sessions = new Map<string, Promise<AgySession>>();
  const knownSessions = new Map<string, string>();
  const catalogListeners = new Set<(catalog: AgyCatalog) => void>();
  const titleListeners = new Set<(sessionID: string, title: string) => void>();

  const idleTimeout = options.idleTimeout ?? 0;

  let connection: Promise<AgyConnection> | undefined;
  let catalog: Promise<AgyCatalog> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let activeOperations = 0;

  // Which process the current state belongs to, so the exit of an older one does not clear it.
  let generation = 0;

  function clearIdleTimer(): void {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  }

  function scheduleIdle(): void {
    clearIdleTimer();

    const current = connection;

    if (idleTimeout <= 0 || activeOperations > 0 || !current) {
      return;
    }

    idleTimer = setTimeout(() => {
      idleTimer = undefined;

      void closeIdle(current);
    }, idleTimeout);
    idleTimer.unref();
  }

  async function track<T>(operation: () => Promise<T>): Promise<T> {
    activeOperations += 1;
    clearIdleTimer();

    try {
      return await operation();
    } finally {
      activeOperations -= 1;
      scheduleIdle();
    }
  }

  function reset(): void {
    clearIdleTimer();
    connection = undefined;
    listeners.clear();
    owners.clear();
    sessions.clear();
  }

  async function closeIdle(current: Promise<AgyConnection>): Promise<void> {
    generation += 1;
    reset();
    options.log('agy acp idle; closing process');

    const { agy, client } = await current;

    client.close();
    agy.kill();
  }

  function announce(configOptions: readonly SessionConfigOption[] | null | undefined): AgyCatalog {
    const read = readCatalog(configOptions);

    if (read.models.length > 0) {
      for (const listener of catalogListeners) {
        listener(read);
      }
    }

    return read;
  }

  async function start(): Promise<AgyConnection> {
    const agy = spawnAgy({
      ...options.process,
      onStderr: (text) => options.log('agy stderr', text.trimEnd()),
    });

    generation += 1;

    const started = generation;

    const watchExit = async () => {
      try {
        options.log('agy acp exited', await agy.exited);
      } catch (error: unknown) {
        options.log('agy acp could not start', error);
      }

      if (generation === started) {
        reset();
      }
    };

    void watchExit();

    try {
      const client = await connectAgyClient(agy.stream, {
        onSessionUpdate: ({ sessionId, update }) => {
          if (update.sessionUpdate === 'session_info_update' && typeof update.title === 'string') {
            const title = update.title.trim();
            const owner = owners.get(sessionId);

            if (title.length > 0 && owner) {
              for (const listener of titleListeners) {
                listener(owner.sessionID, title);
              }
            }
          }

          listeners.get(sessionId)?.(update);
        },
        requestPermission: (request, signal) => {
          const owner = owners.get(request.sessionId);

          return owner
            ? owner.requestPermission(request, owner.sessionID, signal)
            : Promise.resolve({ outcome: { outcome: 'cancelled' } });
        },
      });

      return { agy, client };
    } catch (error: unknown) {
      agy.kill();

      throw error;
    }
  }

  function connect(): Promise<AgyConnection> {
    connection ??= start().catch((error: unknown) => {
      reset();

      throw error;
    });

    return connection;
  }

  function bind(client: AgyClient, id: string, cwd: string, configOptions: readonly SessionConfigOption[] | null | undefined) {
    const values = new Map<string, string>();

    for (const option of configOptions ?? []) {
      if (option.type === 'select') {
        values.set(option.id, option.currentValue);
      }
    }

    const session: AgySession = {
      id,
      configure: (configId, value) =>
        track(async () => {
          if (values.get(configId) === value) {
            return;
          }

          await client.setConfigOption({ sessionId: id, configId, value });
          values.set(configId, value);
        }),
      prompt: (prompt, onUpdate, signal) =>
        track(async () => {
          listeners.set(id, onUpdate);

          try {
            return await client.prompt({ sessionId: id, prompt: [...prompt] }, signal);
          } finally {
            if (listeners.get(id) === onUpdate) {
              listeners.delete(id);
            }
          }
        }),
      title: () =>
        track(async () => {
          const { sessions: listed } = await client.listSessions({ cwd });

          const match = listed.find((entry) => entry.sessionId === id);
          const trimmed = match?.title?.trim();

          return trimmed && trimmed.length > 0 ? trimmed : undefined;
        }),
    };

    return session;
  }

  async function open(
    sessionID: string,
    cwd: string,
    requestPermission: RequestPermission,
    resumeId?: string,
  ): Promise<AgySession> {
    return track(async () => {
      const { client } = await connect();
      const savedId = knownSessions.get(sessionID) ?? resumeId;

      let id: string;
      let configOptions: readonly SessionConfigOption[] | null | undefined;

      if (savedId) {
        try {
          const resumed = await client.resumeSession({ sessionId: savedId, cwd, mcpServers: [] });

          id = savedId;
          configOptions = resumed.configOptions;
        } catch (error: unknown) {
          options.log('could not resume agy session; starting a new one', error);

          const created = await client.newSession({ cwd, mcpServers: [] });

          id = created.sessionId;
          configOptions = created.configOptions;
        }
      } else {
        const created = await client.newSession({ cwd, mcpServers: [] });

        id = created.sessionId;
        configOptions = created.configOptions;
      }

      knownSessions.set(sessionID, id);
      owners.set(id, { sessionID, requestPermission });
      announce(configOptions);

      return bind(client, id, cwd, configOptions);
    });
  }

  async function readAgyCatalog(): Promise<AgyCatalog> {
    return track(async () => {
      const { client } = await connect();
      const created = await client.newSession({ cwd: options.process.cwd, mcpServers: [] });

      await client.closeSession({ sessionId: created.sessionId });

      return announce(created.configOptions);
    });
  }

  return {
    catalog: () => {
      catalog ??= readAgyCatalog().catch((error: unknown) => {
        catalog = undefined;

        throw error;
      });

      return catalog;
    },
    watchCatalog: (listener) => {
      catalogListeners.add(listener);

      return () => {
        catalogListeners.delete(listener);
      };
    },
    watchTitles: (listener) => {
      titleListeners.add(listener);

      return () => {
        titleListeners.delete(listener);
      };
    },
    session: (sessionID, cwd, requestPermission, resumeId) => {
      let session = sessions.get(sessionID);

      if (!session) {
        session = open(sessionID, cwd, requestPermission, resumeId);
        sessions.set(sessionID, session);
        session.catch(() => {
          if (sessions.get(sessionID) === session) {
            sessions.delete(sessionID);
          }
        });
      }

      return session;
    },
    existing: (sessionID) => sessions.get(sessionID),
    forget: async (sessionID) => {
      knownSessions.delete(sessionID);

      const session = sessions.get(sessionID);
      const current = connection;

      if (!session || !current) {
        return;
      }

      sessions.delete(sessionID);

      await track(async () => {
        const [{ client }, { id }] = await Promise.all([current, session]);

        owners.delete(id);
        listeners.delete(id);
        await client.closeSession({ sessionId: id });
      });
    },
    dispose: async () => {
      const current = connection;

      generation += 1;
      reset();
      knownSessions.clear();
      catalog = undefined;
      catalogListeners.clear();
      titleListeners.clear();

      if (current) {
        const { agy, client } = await current.catch(() => ({ agy: undefined, client: undefined }));

        client?.close();
        agy?.kill();
      }
    },
  };
}
