import { agyErrorKind, connectAgyClient } from '../../acp/client/client.ts';
import { createToolBridge } from '../../mcp/bridge/bridge.ts';
import { elicitationAnswer, questionFormOf } from '../../opencode/elicitation/elicitation.ts';
import { QUESTION_TOOL } from '../../opencode/elicitation/elicitation.types.ts';
import { readCatalog, selectValues } from '../../opencode/models/models.ts';
import { THOUGHT_LEVEL_OPTION_ID } from '../../opencode/models/models.types.ts';
import { withCodemodeCatalog } from '../../opencode/tools/tools.ts';
import { CATALOG_LIMIT, TOOLS_RULES } from '../../opencode/tools/tools.types.ts';
import { createTurnRunner } from '../../opencode/turn-runner/turn-runner.ts';
import { spawnAgy } from '../process/process.ts';

import type { AgyClient } from '../../acp/client/client.types.ts';
import type { BridgeTool, CallToolResult } from '../../mcp/bridge/bridge.types.ts';
import type { AgyCatalog, CatalogSource } from '../../opencode/models/models.types.ts';
import type { RegistryTool, ToolRegistry } from '../../opencode/tools/tools.types.ts';
import type {
  AgyConnection,
  AgyRuntime,
  AgyRuntimeOptions,
  AgySession,
  ForkSource,
  OpenedAcpSession,
  RequestPermission,
  SessionActivity,
  SessionOwner,
  SessionUsage,
} from './runtime.types.ts';
import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  InitializeResponse,
  McpServer,
  NewSessionRequest,
  SessionConfigOption,
  SessionUpdate,
} from '@agentclientprotocol/sdk';

/**
 * How long listing a session's tools waits for OpenCode's tool registry before it builds the Code Mode catalog without
 * its groups, in milliseconds.
 */
const REGISTRY_TIMEOUT = 2_000;

/**
 * No tools bridged.
 */
const NONE: ReadonlySet<string> = new Set();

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
  const usageCommands = new Set<string>();
  const owners = new Map<string, SessionOwner>();
  const sessions = new Map<string, Promise<AgySession>>();
  const knownSessions = new Map<string, string>();
  const catalogListeners = new Set<(catalog: AgyCatalog) => void>();
  const titleListeners = new Set<(sessionID: string, title: string) => void>();

  const idleTimeout = options.idleTimeout ?? 0;

  // OpenCode sessions whose ACP session got the bridge in this `agy` process: only theirs are bridged calls.
  const bridgedSessions = new Set<string>();

  // Each OpenCode session's tool registry reader (its location's), for the Code Mode catalog.
  const registries = new Map<string, ToolRegistry>();

  // Each open session's operations in flight and its idle close, by OpenCode session.
  const activity = new Map<string, SessionActivity>();

  // ACP sessions being closed, by OpenCode session: reopening one waits for its `session/close` first.
  const closing = new Map<string, Promise<void>>();

  // Turns outlive a model call when `agy` calls OpenCode's tools through the bridge; without `bridge`, none is offered.
  const turns = createTurnRunner({ ...options.turns, offered });

  const bridge =
    options.bridge &&
    createToolBridge({
      launch: options.bridge,
      onCall: (call) => turns.call(call.sessionID, call),
      describe,
      log: options.log,
    });

  // Whether the bridge listens; when it cannot start, `agy` runs without it.
  let bridgeReady = false;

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

  function activityOf(sessionID: string): SessionActivity {
    let state = activity.get(sessionID);

    if (!state) {
      state = { active: 0, timer: undefined };
      activity.set(sessionID, state);
    }

    return state;
  }

  function clearActivity(sessionID: string): void {
    clearTimeout(activity.get(sessionID)?.timer);
    activity.delete(sessionID);
  }

  // Arms the session's idle close once nothing of it runs; a state no longer current (its session closed) stays off.
  function scheduleSessionIdle(sessionID: string, state: SessionActivity): void {
    clearTimeout(state.timer);

    state.timer = undefined;

    if (state.active > 0 || activity.get(sessionID) !== state) {
      return;
    }

    if (!sessions.has(sessionID)) {
      activity.delete(sessionID);

      return;
    }

    if (idleTimeout <= 0) {
      return;
    }

    state.timer = setTimeout(() => {
      state.timer = undefined;
      options.log('agy session idle; closing it', sessionID);

      void release(sessionID);
    }, idleTimeout);

    state.timer.unref();
  }

  // An operation of one session: it keeps both the session and `agy` from closing while it runs.
  async function busy<T>(sessionID: string, operation: () => Promise<T>): Promise<T> {
    const state = activityOf(sessionID);

    state.active += 1;
    clearTimeout(state.timer);
    state.timer = undefined;

    try {
      return await track(operation);
    } finally {
      state.active -= 1;
      scheduleSessionIdle(sessionID, state);
    }
  }

  // Closes the session's ACP session, which stops its bridge server, and keeps its ACP ID so the next turn resumes it.
  // Not an operation of `agy`: closing an idle session never delays closing an idle process.
  function release(sessionID: string): Promise<void> {
    const session = sessions.get(sessionID);
    const current = connection;

    clearActivity(sessionID);

    if (!session || !current) {
      return closing.get(sessionID) ?? Promise.resolve();
    }

    sessions.delete(sessionID);
    bridgedSessions.delete(sessionID);

    const closeAcp = async () => {
      try {
        const [{ client }, { id }] = await Promise.all([current, session]);

        owners.delete(id);
        usageCommands.delete(id);
        listeners.delete(id);

        await client.closeSession({ sessionId: id });
      } catch (error: unknown) {
        // Once `agy` itself is gone (idle, exited, disposed), so is the session: nothing to report.
        if (connection === current) {
          options.log('could not close the agy session', error);
        }
      }
    };

    const closed = closeAcp().finally(() => {
      if (closing.get(sessionID) === closed) {
        closing.delete(sessionID);
      }
    });

    closing.set(sessionID, closed);

    return closed;
  }

  function reset(): void {
    clearIdleTimer();
    connection = undefined;
    listeners.clear();
    usageCommands.clear();
    owners.clear();
    sessions.clear();
    bridgedSessions.clear();

    for (const state of activity.values()) {
      clearTimeout(state.timer);
    }

    activity.clear();
  }

  function appendText(): string | undefined {
    const setting = options.toolsPrompt ?? false;

    if (typeof setting === 'string') {
      return setting;
    }

    return setting ? TOOLS_RULES : undefined;
  }

  // What `agy` reads in `tools/list`, each time it starts the bridge's server for a session: `execute`'s description
  // carries the Code Mode catalog, so a session resumed later or in another process sees the tools registered since.
  async function describe(sessionID: string, tools: readonly BridgeTool[]): Promise<readonly BridgeTool[]> {
    if ((options.toolsPrompt ?? false) === false || !tools.some((tool) => tool.name === 'execute')) {
      return tools;
    }

    return withCodemodeCatalog(tools, await readRegistry(registries.get(sessionID)), options.catalogLimit ?? CATALOG_LIMIT);
  }

  // The registry is read each time (plugins register late), within `REGISTRY_TIMEOUT`; without it the catalog leaves
  // out the groups.
  async function readRegistry(registry: ToolRegistry | undefined): Promise<readonly RegistryTool[] | undefined> {
    if (!registry) {
      return undefined;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;

    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), REGISTRY_TIMEOUT);
    });

    try {
      return await Promise.race([registry(), timeout]);
    } catch (error: unknown) {
      options.log('could not read OpenCode tool registry; the Code Mode catalog leaves out its groups', error);

      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  function offered(sessionID: string): ReadonlySet<string> {
    return bridge && bridgedSessions.has(sessionID) ? bridge.offered(sessionID) : NONE;
  }

  // A form `agy` asks the user (its `ask_question`) goes to OpenCode's `question` tool as a call of the session's turn,
  // outside the MCP deadline but still subject to the parked turn's TTL; refused, `agy` asks in the chat instead.
  async function elicit(request: CreateElicitationRequest, signal: AbortSignal): Promise<CreateElicitationResponse> {
    const sessionId: unknown = 'sessionId' in request ? request.sessionId : undefined;
    const toolCallId: unknown = 'toolCallId' in request ? request.toolCallId : undefined;
    const owner = typeof sessionId === 'string' ? owners.get(sessionId) : undefined;
    const form = questionFormOf(request);

    if (!owner || !form || !offered(owner.sessionID).has(QUESTION_TOOL)) {
      throw new Error('OpenCode cannot ask this form; ask in the chat.');
    }

    const { promise: answered, resolve } = Promise.withResolvers<CallToolResult>();

    turns.call(owner.sessionID, {
      name: QUESTION_TOOL,
      arguments: { questions: form.questions },
      respond: resolve,
      signal,
      replaces: typeof toolCallId === 'string' ? toolCallId : undefined,
    });

    return elicitationAnswer(form, await answered);
  }

  async function closeIdle(current: Promise<AgyConnection>): Promise<void> {
    generation += 1;
    reset();

    options.log('agy acp idle; closing process');

    const { agy, client } = await current;

    client.close();
    agy.kill();
  }

  function announce(response: CatalogSource): AgyCatalog {
    const read = readCatalog(response);

    if (read.models.length > 0) {
      for (const listener of catalogListeners) {
        listener(read);
      }
    }

    return read;
  }

  async function start(): Promise<AgyConnection> {
    try {
      await bridge?.start();

      bridgeReady = bridge !== undefined;
    } catch (error: unknown) {
      bridgeReady = false;
      options.log('the tools bridge could not start; agy runs without OpenCode tools', error);
    }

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
          if (update.sessionUpdate === 'available_commands_update') {
            if (update.availableCommands.some((command) => command.name === 'usage')) {
              usageCommands.add(sessionId);
            } else {
              usageCommands.delete(sessionId);
            }
          }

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
        elicit,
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

  function bind(
    client: AgyClient,
    sessionID: string,
    id: string,
    cwd: string,
    configOptions: readonly SessionConfigOption[] | null | undefined,
    reopen: () => Promise<readonly SessionConfigOption[] | null | undefined>,
  ) {
    let current = selectors(configOptions);
    let reading: Promise<SessionUsage | undefined> | undefined;

    async function readSessionUsage(signal: AbortSignal): Promise<SessionUsage | undefined> {
      let report = '';

      const collect = (update: SessionUpdate) => {
        if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
          report += update.content.text;
        }
      };

      listeners.set(id, collect);

      try {
        const response = await client.prompt(
          { sessionId: id, prompt: [{ type: 'text', text: '/usage' }] },
          AbortSignal.any([signal, AbortSignal.timeout(8000)]),
        );

        return response.stopReason === 'end_turn' ? parseSessionUsage(report) : undefined;
      } finally {
        listeners.delete(id);
        reading = undefined;
      }
    }

    async function select(configId: string, value: string): Promise<void> {
      const option = current.find((candidate) => candidate.id === configId);

      if (option?.currentValue === value) {
        return;
      }

      // A header or restored level can predate the live selector. Keep the model's level if it no longer fits.
      if (configId === THOUGHT_LEVEL_OPTION_ID && !selectValues(current, configId).some((item) => item.value === value)) {
        return;
      }

      const result = await client.setConfigOption({ sessionId: id, configId, value });

      // ACP returns the full configuration. A model switch can remove the level selector altogether.
      current = selectors(result.configOptions);
    }

    // `agy` answered that it does not have the session open (`-32002`, before doing anything): resume it, set the
    // options the session had again, and send the request once more. Any other failure, or a second one, is the
    // caller's.
    async function recovering<T>(request: () => Promise<T>): Promise<T> {
      try {
        return await request();
      } catch (error: unknown) {
        if (agyErrorKind(error) !== 'sessionNotFound') {
          throw error;
        }

        options.log('agy no longer had the session open; resuming it', id);

        const previous = current;

        current = selectors(await reopen());

        for (const option of previous) {
          await select(option.id, option.currentValue);
        }

        return request();
      }
    }

    const session: AgySession = {
      id,
      usage: (signal) => {
        if (signal.aborted) {
          return Promise.resolve(undefined);
        }

        if (reading) {
          return reading;
        }

        if (!usageCommands.has(id) || activity.get(sessionID)?.active !== 0) {
          return Promise.resolve(undefined);
        }

        reading = busy(sessionID, () => readSessionUsage(signal)).catch((error: unknown) => {
          options.log('agy session usage failed', error);

          return undefined;
        });

        return reading;
      },
      configure: (configId, value) =>
        busy(sessionID, async () => {
          await reading;

          await recovering(() => select(configId, value));
        }),
      prompt: (prompt, onUpdate, signal) =>
        busy(sessionID, async () => {
          await reading;
          listeners.set(id, onUpdate);

          try {
            return await recovering(() => {
              // Cancellation may have landed while waiting for a usage read or a session resume.
              signal?.throwIfAborted();

              return client.prompt({ sessionId: id, prompt: [...prompt] }, signal);
            });
          } finally {
            if (listeners.get(id) === onUpdate) {
              listeners.delete(id);
            }
          }
        }),
      title: () =>
        busy(sessionID, async () => {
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
    resumeId: string | undefined,
    tools: readonly BridgeTool[],
    forkFrom: ForkSource | undefined,
    isCurrent: () => boolean,
  ): Promise<AgySession> {
    return busy(sessionID, async () => {
      // A session closed a moment ago (idle) is resumed only once `agy` has closed it.
      await closing.get(sessionID);

      const { client } = await connect();

      const savedId = knownSessions.get(sessionID) ?? resumeId;
      const mcpServers: McpServer[] = bridge && bridgeReady && tools.length > 0 ? [bridge.server(sessionID)] : [];

      // A new session with the bridge gets the tools' rules at the end of `agy`'s system prompt. Only on `session/new`:
      // the session keeps the text, and `session/resume` with it would add a second copy (agy 1.5.20).
      const append = mcpServers.length > 0 && appendsSystemPrompt(client.agent) ? appendText() : undefined;

      const created: Omit<NewSessionRequest, 'cwd'> = {
        mcpServers,
        ...(append === undefined ? {} : { _meta: { antigravity: { systemPrompt: { append } } } }),
      };

      const startNew = async (): Promise<OpenedAcpSession> => {
        const opened = await client.newSession({ cwd, ...created });

        return { id: opened.sessionId, response: opened };
      };

      let started: OpenedAcpSession;

      if (savedId) {
        try {
          const resumed = await client.resumeSession({ sessionId: savedId, cwd, mcpServers });

          started = { id: savedId, response: resumed };
        } catch (error: unknown) {
          options.log('could not resume agy session; starting a new one', error);

          started = await startNew();
        }
      } else if (forkFrom !== undefined && forksSessions(client.agent, forkFrom)) {
        // The fork keeps the source's history and appended system prompt text, so nothing is appended again. A cut
        // goes in the `_meta` agy 1.5.28 reads for it, under JetBrains' key; it rejects an unknown `messageId`.
        const cut =
          forkFrom.messageId === undefined
            ? {}
            : { _meta: { jetbrains: { air: { fork: { messageId: forkFrom.messageId } } } } };

        try {
          const forked = await client.forkSession({ sessionId: forkFrom.sessionId, cwd, mcpServers, ...cut });

          started = { id: forked.sessionId, response: forked };
        } catch (error: unknown) {
          options.log('could not fork agy session; starting a new one', error);

          started = await startNew();
        }
      } else {
        started = await startNew();
      }

      const { id, response } = started;

      if (isCurrent()) {
        knownSessions.set(sessionID, id);
        owners.set(id, { sessionID, requestPermission });

        if (mcpServers.length > 0) {
          bridgedSessions.add(sessionID);
        }
      }

      announce(response);

      // The same `session/resume` an open with a saved ID sends: no appended system prompt, which the session keeps.
      const reopen = async () => (await client.resumeSession({ sessionId: id, cwd, mcpServers })).configOptions;

      return bind(client, sessionID, id, cwd, response.configOptions, reopen);
    });
  }

  async function readAgyCatalog(): Promise<AgyCatalog> {
    return track(async () => {
      const { client } = await connect();

      const created = await client.newSession({ cwd: options.process.cwd, mcpServers: [] });

      await client.closeSession({ sessionId: created.sessionId });

      return announce(created);
    });
  }

  return {
    embedsMedia: () =>
      track(async () => {
        const { client } = await connect();

        return client.agent.agentCapabilities?.promptCapabilities?.audio === true;
      }),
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
    session: (sessionID, cwd, requestPermission, resumeId, tools = [], registry, forkFrom) => {
      bridge?.setTools(sessionID, tools);

      if (registry) {
        registries.set(sessionID, registry);
      }

      let session = sessions.get(sessionID);

      // Asking for an open session restarts its idle close: the turn that asked configures and prompts it next.
      const state = activity.get(sessionID);

      if (session && state) {
        scheduleSessionIdle(sessionID, state);
      }

      if (!session) {
        let opened: Promise<AgySession> | undefined;

        const isCurrent = () => sessions.get(sessionID) === opened;

        opened = open(sessionID, cwd, requestPermission, resumeId, tools, forkFrom, isCurrent);

        session = opened;
        sessions.set(sessionID, opened);

        opened.catch(() => {
          if (isCurrent()) {
            sessions.delete(sessionID);
            clearActivity(sessionID);
          }
        });
      }

      return session;
    },
    existing: (sessionID) => {
      return sessions.get(sessionID);
    },
    offered,
    turns,
    forget: async (sessionID) => {
      knownSessions.delete(sessionID);
      registries.delete(sessionID);

      await release(sessionID);
    },
    dispose: async () => {
      const current = connection;

      reset();
      generation += 1;
      catalog = undefined;

      knownSessions.clear();
      catalogListeners.clear();
      titleListeners.clear();

      turns.dispose();

      if (current) {
        const { agy, client } = await current.catch(() => ({ agy: undefined, client: undefined }));

        client?.close();
        agy?.kill();
      }

      await bridge?.dispose();
    },
  };
}

/**
 * Reads only the session heading, never the account's human-readable quota or arbitrary text from a turn.
 *
 * @param report Concatenated ACP message chunks.
 * @returns Counts when `agy` returned its known format, otherwise `undefined`.
 */
export function parseSessionUsage(report: string): SessionUsage | undefined {
  const match = /^### Session\r?\n- Context: (\d+) \/ (\d+) tokens \(\d+(?:\.\d+)?%\)\r?\n- Total tokens: (\d+)\s*$/m.exec(
    report,
  );

  if (!match) {
    return undefined;
  }

  const used = Number(match[1]);
  const size = Number(match[2]);
  const total = Number(match[3]);

  return size > 0 && [used, size, total].every(Number.isSafeInteger) ? { used, size, total } : undefined;
}

/**
 * Keep the choices and the current value together for each selector (model, thinking level, mode).
 */
function selectors(configOptions: readonly SessionConfigOption[] | null | undefined) {
  return (configOptions ?? []).filter((option) => option.type === 'select');
}

/**
 * Whether `agy` takes `_meta.antigravity.systemPrompt.append` on `session/new`: it says so in `initialize`
 * (`agentCapabilities._meta.antigravity.systemPrompt.append`, agy 1.5.20).
 */
function appendsSystemPrompt(agent: InitializeResponse): boolean {
  return fieldOf(fieldOf(fieldOf(agent.agentCapabilities?._meta, 'antigravity'), 'systemPrompt'), 'append') === true;
}

/**
 * Whether `agy` forks sessions with `session/fork`: it says so in `initialize` (`sessionCapabilities.fork`,
 * agy 1.5.23).
 */
function forksSessions(agent: InitializeResponse, source: ForkSource): boolean {
  if (fieldOf(fieldOf(agent.agentCapabilities, 'sessionCapabilities'), 'fork') === undefined) {
    return false;
  }

  if (source.messageId === undefined) {
    return true;
  }

  // Older servers silently copy the whole conversation. Never restore turns the user discarded.
  const version = agent.agentInfo?.version;

  return (
    typeof version === 'string' &&
    /^\d+\.\d+\.\d+$/.test(version) &&
    version.localeCompare('1.5.28', 'en', { numeric: true }) >= 0
  );
}

function fieldOf(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object' ? Reflect.get(value, key) : undefined;
}
