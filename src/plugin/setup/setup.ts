import { homedir } from 'node:os';

import { acquireAgyRuntime } from '../../agy/pool/pool.ts';
import { DEFAULT_AGY_ARGS } from '../../agy/process/process.ts';
import { readAgyUsage } from '../../agy/usage/usage.ts';
import { createAttachments } from '../../opencode/attachments/attachments.ts';
import { compactAgySession, createCompactionReasons } from '../../opencode/compaction/compaction.ts';
import { toProviderId } from '../../opencode/ids/ids.ts';
import { createLanguageModel } from '../../opencode/language-model/language-model.ts';
import { SESSION_HEADER, VARIANT_HEADER } from '../../opencode/language-model/language-model.types.ts';
import {
  keepContextWindows,
  limitCatalog,
  parseCatalog,
  toModelInfo,
  withContextWindow,
} from '../../opencode/models/models.ts';
import { PROVIDER_ID } from '../../opencode/models/models.types.ts';
import { answerPermission, permissionCheckFor, refusalReason } from '../../opencode/permission/permission.ts';
import { isConversationMessage } from '../../opencode/prompt/prompt.ts';
import {
  forkPoint,
  forksWholeConversation,
  heldFilesOf,
  parseSessionMapping,
  pendingInputOf,
  pendingToolResultsOf,
  rememberSession,
  rewindPoint,
} from '../../opencode/sessions/sessions.ts';
import { isBridgedToolName, skillCatalog, storedToolResult, toolMatcher, toRegistryTool } from '../../opencode/tools/tools.ts';
import { registerUsage } from '../../opencode/usage/usage.ts';
import { USAGE_TIMEOUT } from '../../opencode/usage/usage.types.ts';
import { readOptions } from '../options/options.ts';

import type { AgySession, ForkSource, RequestPermission } from '../../agy/runtime/runtime.types.ts';
import type { AgyUsage } from '../../agy/usage/usage.types.ts';
import type { BridgeLaunch } from '../../mcp/bridge/bridge.types.ts';
import type { LanguageModel } from '../../opencode/ai-sdk/ai-sdk.types.ts';
import type { CompactionRecovery } from '../../opencode/language-model/language-model.types.ts';
import type { AgyCatalog, SavedCatalog } from '../../opencode/models/models.types.ts';
import type { HeldFile } from '../../opencode/prompt/prompt.types.ts';
import type { ForkBoundary, StoredMessage } from '../../opencode/sessions/sessions.types.ts';
import type { BridgeToolResult } from '../../opencode/tools/tools.types.ts';
import type { UsageRegistration } from '../../opencode/usage/usage.types.ts';
import type { PendingInput, SessionMessages } from './setup.types.ts';
import type { Model, Plugin } from '@opencode/plugin';
import type { AISDKHooks } from '@opencode/plugin/promise/aisdk';
import type { ProviderEditor } from '@opencode/plugin/promise/provider';
import type { SessionHooks } from '@opencode/plugin/promise/session';

/**
 * The provider package OpenCode is told about. The `aisdk:` prefix routes it through the AI SDK hooks, where this
 * plugin supplies the language model, so nothing is ever installed under this name.
 */
const PROVIDER_PACKAGE = 'aisdk:opencode-plugin-antigravity-acp';

/**
 * The compaction recorded when OpenCode compacts on its own: `agy` keeps the conversation's context in its session
 * and compacts it itself near its threshold, so nothing runs in `agy`.
 */
const COMPACTION_SUMMARY = 'Antigravity keeps the context of this conversation in its own session and compacts it itself.';

/**
 * The compaction recorded once `agy` compacted its session on the user's request.
 */
const AGY_COMPACTION_SUMMARY = 'Antigravity compacted this conversation in its own session.';

/**
 * How long the compaction hook waits for the event that says why it runs, in milliseconds. The event arrives within
 * milliseconds; without it the compaction stays local.
 */
const COMPACTION_REASON_TIMEOUT = 2_000;

/**
 * How long a model call that brings only OpenCode's checkpoint waits for the automatic compaction's input to be
 * recorded, in milliseconds. Its events arrive within milliseconds; without them the call is refused as before.
 */
const PENDING_INPUT_TIMEOUT = 1_000;

/**
 * The variable that sets `agy`'s auto-compaction threshold (agy 1.5.16).
 */
const AUTO_COMPACT_ENV = 'AGY_CLI_AUTO_COMPACT_OVERRIDE';

/**
 * The longest title taken from the first user message, in characters.
 */
const TITLE_LENGTH = 60;

/**
 * The default title when no user message is found in the session.
 */
const FALLBACK_TITLE = 'Antigravity session';

/**
 * The plugin-storage key of the last catalog `agy` sent, registered at once on the next start.
 */
const CATALOG_KEY = 'catalog';

/**
 * Saved ACP IDs and pending rewind cuts. A cut replaces its old ID until the next turn opens its own fork.
 */
const SESSIONS_KEY = 'sessions';

/**
 * How long the first start, with no saved catalog, waits for `agy` to list its models before going on without them,
 * in milliseconds. The read carries on in the background and registers them when it ends.
 */
const FIRST_DISCOVERY_TIMEOUT = 20_000;

/**
 * The events that tell a manual compaction from one OpenCode starts on its own, and when it is over.
 */
const COMPACTION_EVENTS = ['session.compaction.started', 'session.compaction.ended', 'session.compaction.failed'] as const;

/**
 * OpenCode can apply a summary prepared before the user wrote their message, without calling `compaction` again.
 * Follow admission and delivery separately: a queued prompt belongs to a later step.
 */
const INPUT_EVENTS = [
  'session.inbox.enqueued',
  'session.inbox.cancelled',
  'session.inbox.delivered',
  'session.step.started',
] as const;

/**
 * Tool settlement events for bridged calls: if an automatic compaction runs between a parked `tool-calls` step and
 * the resuming model call, OpenCode folds those tool results into `<conversation-checkpoint>` instead of sending them.
 */
const TOOL_EVENTS = ['session.tool.success', 'session.tool.failed'] as const;

/**
 * The events that say OpenCode stopped running a session: a turn parked on a bridged tool is then cancelled, since no
 * model call will bring the tool's result back.
 */
const EXECUTION_EVENTS = ['session.execution.interrupted', 'session.execution.failed', 'session.execution.succeeded'] as const;

/**
 * The event that says an OpenCode session is gone: its ACP session closes, which stops its tools bridge server, and
 * its saved ACP session ID is dropped.
 */
const DELETION_EVENTS = ['session.deleted'] as const;

/**
 * The event that says an OpenCode session was forked: when it copied a whole `antigravity` conversation, or cut it
 * between turns, its first turn forks the parent's `agy` conversation (cut after the last turn kept) instead of
 * starting a new one.
 */
const FORK_EVENTS = ['session.forked', 'session.revert.committed'] as const;

/**
 * Scopes every hook to the `antigravity` provider: other providers' requests never reach them.
 */
const HOOK_OPTIONS = {
  providerID: PROVIDER_ID,
} as const;

/**
 * Creates the plugin's `setup` for a bridge entry: the script `agy` runs with `node` from `PATH` as the tools bridge's
 * MCP server. Plugins themselves run inside the OpenCode binary (on Bun), so the bridge names `node` explicitly rather
 * than `process.execPath`. `src/index.ts` passes the bundle's own path; tests pass `tests/fixtures/mcp-bridge.ts`.
 *
 * @param bridgeEntry The absolute path of the script that runs the bridge's MCP server.
 *
 * @returns The `setup` of the OpenCode server plugin.
 */
export function createSetup(bridgeEntry: string): (context: Plugin.Context) => Promise<() => Promise<void>> {
  const bridge: BridgeLaunch = {
    command: 'node',
    args: [bridgeEntry],
  };

  return (context) => setup(context, bridge);
}

/**
 * Sets the plugin up in one OpenCode location: the `antigravity` provider, the language models behind it, and the
 * session hooks that limit `agy` to interactive turns and opted-in delegation (see AGENTS.md).
 */
async function setup(context: Plugin.Context, bridge: BridgeLaunch): Promise<() => Promise<void>> {
  const options = readOptions(context.options);

  // Every location of this OpenCode server shares one `agy`: its sessions name their own directories.
  const lease = acquireAgyRuntime({
    process: {
      command: options.command,
      args: [...DEFAULT_AGY_ARGS, ...options.args],
      cwd: homedir(),
      ...(options.autoCompact === undefined ? {} : { extraEnv: { [AUTO_COMPACT_ENV]: options.autoCompact } }),
    },
    log,
    idleTimeout: options.idleTimeout,
    ...(options.tools ? { bridge, toolsPrompt: options.toolsPrompt, catalogLimit: options.catalogLimit } : {}),
  });

  const { runtime } = lease;

  // Registered once the provider is; until then, and when it fails, turns end without reading the quota.
  let usage: UsageRegistration | undefined;

  function readUsage(): Promise<AgyUsage> {
    return readAgyUsage({ command: options.command, timeout: USAGE_TIMEOUT });
  }

  const requestPermission: RequestPermission = async (request, sessionID) => {
    // A call to the bridge only hands the tool to OpenCode, which applies its own rules when it runs it.
    if (isBridgedToolName(request.toolCall.name, runtime.offered(sessionID))) {
      return answerPermission(request.options, true);
    }

    const check = permissionCheckFor(request);

    try {
      await context.permission.assert({
        sessionID,
        action: check.action,
        resources: [...check.resources],
        metadata: { ...check.metadata },
      });

      return answerPermission(request.options, true);
    } catch (error: unknown) {
      log(`${check.action} refused`, error);
      runtime.turns.refuse(sessionID, request.toolCall.toolCallId, refusalReason(error));

      return answerPermission(request.options, false);
    }
  };

  const excludedTool = toolMatcher(options.excludeTools);

  // Read when a new session gets the bridge, not now: plugins register their tools late.
  const toolRegistry = async () => (await context.tool.list()).map(toRegistryTool).filter((tool) => !excludedTool(tool));

  const attachments = createAttachments();
  const languageModels = new Map<string, LanguageModel>();
  const savedSessions = parseSessionMapping(await context.storage.get(SESSIONS_KEY).catch(() => undefined));
  const provisionalTitles = new Map<string, string>();
  const knownAgyTitles = new Map<string, string>();
  const syncedTitles = new Set<string>();

  // Forked OpenCode sessions whose first turn forks their parent's `agy` conversation, by OpenCode session.
  const pendingForks = new Map<string, ForkSource>();
  const rewinds = new Map<string, Promise<void>>();

  // The inbox event carries resolved skills and file bytes. Delivery only names the inbox ID.
  const queuedInputs = new Map<string, Map<string, StoredMessage>>();
  const deliveredInputs = new Map<string, StoredMessage[]>();
  const stepToolResults = new Map<string, Map<string, BridgeToolResult>>();
  const pendingInputs = new Map<string, PendingInput>();

  // Step hooks write directly to history. Keep delivery IDs through retries and compaction, without retaining payloads.
  const deliveredIDs = new Map<string, Set<string>>();

  // Model calls waiting for an automatic compaction's input to be recorded, by OpenCode session.
  const inputWaiters = new Map<string, Set<() => void>>();

  // Session mapping saves apply one at a time, so an older write never overwrites a newer one.
  let savingSessions = Promise.resolve();

  function notifyInputWaiters(sessionID: string): void {
    for (const notify of inputWaiters.get(sessionID) ?? []) {
      notify();
    }
  }

  function savedSessionId(sessionID: string): string | undefined {
    const saved = savedSessions.get(sessionID);

    return typeof saved === 'string' ? saved : undefined;
  }

  function forkSource(sessionID: string): ForkSource | undefined {
    const saved = savedSessions.get(sessionID);

    return typeof saved === 'object' ? saved : pendingForks.get(sessionID);
  }

  function waitForPendingInput(sessionID: string): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    const waiters = inputWaiters.get(sessionID) ?? new Set<() => void>();
    const timer = setTimeout(resolve, PENDING_INPUT_TIMEOUT);

    timer.unref();
    waiters.add(resolve);
    inputWaiters.set(sessionID, waiters);

    const stopWaiting = () => {
      clearTimeout(timer);
      waiters.delete(resolve);

      if (waiters.size === 0) {
        inputWaiters.delete(sessionID);
      }
    };

    return promise.finally(stopWaiting);
  }

  async function takeCompactionRecovery(sessionID: string, wait: boolean): Promise<CompactionRecovery | undefined> {
    await rewinds.get(sessionID);

    // OpenCode can apply a summary prepared in the background and call the model before its compaction events reach
    // the plugin: wait for `session.compaction.started` a bounded time rather than refuse the user's message.
    if (wait && !pendingInputs.has(sessionID)) {
      await waitForPendingInput(sessionID);
    }

    const pending = pendingInputs.get(sessionID);

    pendingInputs.delete(sessionID);
    deliveredInputs.delete(sessionID);
    stepToolResults.delete(sessionID);

    return pending?.recovery;
  }

  async function heldFiles(sessionID: string): Promise<readonly HeldFile[]> {
    try {
      return heldFilesOf(await context.session.context({ sessionID }));
    } catch (error: unknown) {
      log('could not read the audio and video OpenCode kept from the model', error);

      return [];
    }
  }

  function learnSessionId(sessionID: string, agySessionId: string): void {
    // Opened, forked or not: from now on the session resumes its own conversation.
    pendingForks.delete(sessionID);

    if (rememberSession(savedSessions, sessionID, agySessionId)) {
      saveSessions();
    }
  }

  function saveSessions(): void {
    const snapshot = Object.fromEntries(savedSessions);

    const write = async () => {
      try {
        await context.storage.set(SESSIONS_KEY, snapshot);
      } catch (error: unknown) {
        log('could not save the agy session mapping', error);
      }
    };

    savingSessions = savingSessions.then(write);
  }

  const languageModel = (modelId: string): LanguageModel => {
    let model = languageModels.get(modelId);

    if (!model) {
      model = createLanguageModel(modelId, {
        runtime,
        directory: context.location.directory,
        tools: options.tools,
        autoRetry: options.autoRetry,
        models: options.models,
        toolRegistry,
        excludedTool,
        requestPermission,
        stageFile: attachments.write,
        onContextWindow: learnContextWindow,
        savedSessionId,
        forkSource,
        heldFiles,
        takeCompactionRecovery,
        onSessionId: learnSessionId,
        onTurnEnd: endTurn,
      });
      languageModels.set(modelId, model);
    }

    return model;
  };

  const saved = parseCatalog(await context.storage.get(CATALOG_KEY).catch(() => undefined), options.models);

  let catalog: AgyCatalog | undefined = saved;
  let models: readonly Model.Info[] = saved?.models.map(toModelInfo) ?? [];

  const compactionReasons = createCompactionReasons();

  // Catalog changes apply one at a time, so a slower reload or save never overwrites a newer one.
  let applying = Promise.resolve();

  function apply(next: AgyCatalog): Promise<void> {
    const changed = JSON.stringify(next) !== JSON.stringify(catalog);

    catalog = next;

    if (!changed) {
      return applying;
    }

    const write = async () => {
      models = next.models.map(toModelInfo);

      try {
        await context.provider.reload();

        const stored: SavedCatalog = {
          models: next.models.map((model) => ({ ...model, thoughtLevels: [...model.thoughtLevels] })),
          scope: options.models,
        };

        await context.storage.set(CATALOG_KEY, stored);
      } catch (error: unknown) {
        log('could not register the models agy offers', error);
      }
    };

    applying = applying.then(write);

    return applying;
  }

  function learnCatalog(next: AgyCatalog): void {
    void apply(keepContextWindows(limitCatalog(next, options.models), catalog));
  }

  function learnContextWindow(modelId: string, contextWindow: number): void {
    const next = catalog && withContextWindow(catalog, modelId, contextWindow);

    if (next) {
      void apply(next);
    }
  }

  function sdkCallback(input: AISDKHooks['sdk']): void {
    input.sdk = { languageModel };
  }

  function languageCallback(input: AISDKHooks['language']): void {
    input.language = languageModel(input.model.id);
  }

  function isDirectSynthetic(sessionID: string, message: SessionMessages[number]): boolean {
    return message.type === 'synthetic' && !deliveredIDs.get(sessionID)?.has(message.id);
  }

  async function contextCallback(event: SessionHooks['context']): Promise<void> {
    // The initial skill list can outlive a permission change. Updates arrive as unstructured system messages.
    const hasUpdates = event.messages.some((message) => message.role === 'system');

    // Automation prompts and harness notices must not start a turn or cancel one parked on a tool.
    event.messages = event.messages.filter(isConversationMessage);

    // OpenCode presents experimental.step text as user input with no required metadata. Only the part after
    // the last assistant can reach agy. Skip the history read when the inbox accounts for all of that input.
    const delivered = deliveredIDs.get(event.sessionID);
    const last = event.messages.findLastIndex((message) => message.role === 'assistant');

    const needsHistory = event.messages.some(
      (message, index) => index > last && message.role === 'user' && message.id !== undefined && !delivered?.has(message.id),
    );

    if (needsHistory) {
      const history = await context.session.context({ sessionID: event.sessionID });

      const excluded = new Set<string>();

      for (const message of history) {
        if (isDirectSynthetic(event.sessionID, message)) {
          excluded.add(message.id);
        }
      }

      event.messages = event.messages.filter((message) => message.id === undefined || !excluded.has(message.id));
    }

    // agy reads tools/list only when opening the session's MCP server.
    const skill = event.tools['skill'];

    if (
      !skill ||
      hasUpdates ||
      !options.tools ||
      !options.toolsPrompt ||
      excludedTool({ id: 'skill' }) ||
      runtime.existing(event.sessionID)
    ) {
      return;
    }

    try {
      const available = await skillCatalog(event.system, context.skill, options.catalogLimit);

      if (available) {
        skill.description += `\n\n${available}`;
      }
    } catch (error: unknown) {
      log('could not list OpenCode skills; keeping the original skill description', error);
    }
  }

  async function modelRequestCallback(event: SessionHooks['model.request']): Promise<void> {
    if (event.kind === 'generate') {
      throw new Error('Antigravity does not support background generation');
    }

    if (event.kind === 'primary' && !options.allowSubagents) {
      const session = await context.session.get({ sessionID: event.sessionID });

      if (session.parentID) {
        throw new Error('Antigravity subagents are disabled. Enable allowSubagents to delegate tasks to agy.');
      }
    }

    event.headers[SESSION_HEADER] = event.sessionID;

    // OpenCode sends `default` for no selection and can retain a previous model's variant.
    const { id, variant } = event.model;

    if (variant && catalog?.models.find((model) => model.id === id)?.thoughtLevels.includes(variant)) {
      event.headers[VARIANT_HEADER] = variant;
    }
  }

  async function syncTitle(sessionID: string, title: string): Promise<void> {
    if (syncedTitles.has(sessionID)) {
      return;
    }

    const provisional = provisionalTitles.get(sessionID);

    if (provisional === undefined) {
      knownAgyTitles.set(sessionID, title);

      return;
    }

    syncedTitles.add(sessionID);

    try {
      const current = await context.session.get({ sessionID });
      const currentTitle = current.title?.trim() ?? '';

      if (currentTitle.length > 0 && currentTitle !== provisional && currentTitle !== FALLBACK_TITLE) {
        provisionalTitles.delete(sessionID);

        return;
      }

      await context.session.update({ sessionID, title });

      provisionalTitles.delete(sessionID);
    } catch (error: unknown) {
      syncedTitles.delete(sessionID);
      log('could not update the session title from agy', error);
    }
  }

  function learnTitle(sessionID: string, title: string): void {
    void syncTitle(sessionID, title);
  }

  function endTurn(sessionID: string, session: AgySession): void {
    readAgyTitle(sessionID, session);

    // The turn spent quota: read it again for whoever shows it, unless a read is recent.
    void usage?.afterTurn();
  }

  function readAgyTitle(sessionID: string, session: AgySession): void {
    if (syncedTitles.has(sessionID) || !provisionalTitles.has(sessionID)) {
      return;
    }

    const fetchTitle = async () => {
      try {
        const title = await session.title();

        if (title) {
          await syncTitle(sessionID, title);
        }
      } catch (error: unknown) {
        log('could not read the session title from agy', error);
      }
    };

    void fetchTitle();
  }

  async function titleCallback(event: SessionHooks['title']): Promise<void> {
    const agyTitle = knownAgyTitles.get(event.sessionID);

    if (agyTitle) {
      knownAgyTitles.delete(event.sessionID);
      syncedTitles.add(event.sessionID);
      event.result = agyTitle;

      return;
    }

    // `event.messages` holds OpenCode's title prompt, not the conversation: read the session's own messages.
    const messages = await context.session.context({ sessionID: event.sessionID }).catch((error: unknown) => {
      log('could not read the session for its title', error);

      return [];
    });

    const title = titleFrom(messages);

    if (!syncedTitles.has(event.sessionID)) {
      provisionalTitles.set(event.sessionID, title);
    }

    event.result = title;
  }

  async function compactionCallback(event: SessionHooks['compaction']): Promise<void> {
    // Only a compaction the user asked for runs in `agy`: one OpenCode starts on its own, or one whose reason never
    // arrives, is answered here.
    const reason = await compactionReasons.reasonFor(event.sessionID, COMPACTION_REASON_TIMEOUT);
    const pending = pendingInputs.get(event.sessionID);
    const savedId = reason === 'manual' ? savedSessionId(event.sessionID) : undefined;

    const session =
      reason === 'manual'
        ? (runtime.existing(event.sessionID) ??
          (savedId ? runtime.session(event.sessionID, context.location.directory, requestPermission, savedId) : undefined))
        : undefined;

    if (!session) {
      // A foreground compaction can also recover messages admitted before this plugin started, or bridged tool results
      // whose events have not reached `watchEvents` yet. A background precomputation has no start event: never snapshot
      // the current conversation on its behalf.
      if (reason === 'auto' && pending) {
        try {
          const messages = await context.session.context({ sessionID: event.sessionID });
          const message = pendingInputOf(messages.filter((item) => !isDirectSynthetic(event.sessionID, item)));

          if (message) {
            pending.recovery = { kind: 'input', message };
          } else if (!pending.recovery || pending.recovery.kind === 'tool-results') {
            // Events may cover only some parallel calls. Fill in missing IDs without replacing a recorded result.
            const recorded = pending.recovery?.results ?? [];
            const known = new Set(recorded.map((result) => result.toolCallId));

            function isMissing(toolCallId: string): boolean {
              return !known.has(toolCallId) && runtime.turns.hasPending(event.sessionID, toolCallId);
            }

            const missing = pendingToolResultsOf(messages, isMissing);

            if (missing.length > 0) {
              pending.recovery = { kind: 'tool-results', results: [...recorded, ...missing] };
            }
          }
        } catch (error: unknown) {
          log('could not read the session before compacting it', error);
        }
      }

      event.result = { summary: COMPACTION_SUMMARY };

      return;
    }

    const resolved = await session;

    learnSessionId(event.sessionID, resolved.id);

    // A turn parked on an OpenCode tool ends first: `/compact` runs as a turn of its own.
    const interrupted = await runtime.turns.close(event.sessionID);

    const compaction = await compactAgySession(resolved);

    // Manual compaction mid-turn cancels the parked turn, while OpenCode's runner still follows the `tool-calls` step
    // with one checkpoint-only model call. Let that step finish cleanly without calling `agy`.
    if (interrupted && pending && pendingInputs.get(event.sessionID) === pending) {
      pending.recovery = { kind: 'settled' };
      notifyInputWaiters(event.sessionID);
    }

    event.result = {
      summary: compaction.text.length > 0 ? `${AGY_COMPACTION_SUMMARY}\n\n${compaction.text}` : AGY_COMPACTION_SUMMARY,
      metadata: { antigravity: { compacted: true, contextTokens: compaction.contextTokens } },
    };
  }

  async function learnFork(sessionID: string, parentID: string, boundary: ForkBoundary): Promise<void> {
    const parentAgyId = savedSessionId(parentID);

    try {
      const messages = await context.session.context({ sessionID: parentID });

      // A whole copy continues the parent's conversation; one cut between turns, the conversation of the last `agy`
      // turn it kept, cut after it. A parent with neither never ran on Antigravity, or the cut splits a turn.
      const source: ForkSource | undefined =
        parentAgyId && forksWholeConversation(messages, boundary) ? { sessionId: parentAgyId } : forkPoint(messages, boundary);

      if (source) {
        pendingForks.set(sessionID, source);
      }
    } catch (error: unknown) {
      log('could not read the forked session; it starts a new agy conversation', error);
    }
  }

  async function forgetSession(sessionID: string, rewound = false): Promise<void> {
    pendingForks.delete(sessionID);
    queuedInputs.delete(sessionID);
    deliveredInputs.delete(sessionID);
    deliveredIDs.delete(sessionID);
    stepToolResults.delete(sessionID);
    pendingInputs.delete(sessionID);
    provisionalTitles.delete(sessionID);
    knownAgyTitles.delete(sessionID);
    syncedTitles.delete(sessionID);

    // A turn still open (parked on a tool nobody will answer now) ends before its ACP session closes.
    await runtime.turns.close(sessionID);
    await runtime.forget(sessionID);

    if (rewound) {
      try {
        const cut = rewindPoint(await context.session.context({ sessionID }));

        if (cut) {
          rememberSession(savedSessions, sessionID, cut);
          saveSessions();

          return;
        }
      } catch (error: unknown) {
        log('could not read the rewound session; it starts a new agy conversation', error);
      }
    }

    if (savedSessions.delete(sessionID)) {
      saveSessions();
    }
  }

  // OpenCode publishes why a compaction starts right before it runs the hook; the event reaches plugins just after.
  const watchEvents = async () => {
    try {
      const events = context.event.subscribe({
        types: [...COMPACTION_EVENTS, ...INPUT_EVENTS, ...TOOL_EVENTS, ...EXECUTION_EVENTS, ...DELETION_EVENTS, ...FORK_EVENTS],
        signal: stopEvents.signal,
      });

      for await (const event of events) {
        const { sessionID } = event.data;

        if (event.type === 'session.inbox.enqueued') {
          const { item, inboxID } = event.data;

          // Only sessions already using agy can have one of our precomputed summaries.
          if (savedSessions.has(sessionID) && (item.type === 'user' || item.type === 'synthetic')) {
            const queued = queuedInputs.get(sessionID) ?? new Map<string, StoredMessage>();

            queued.set(inboxID, { type: item.type, ...item.payload });
            queuedInputs.set(sessionID, queued);
          }
        } else if (event.type === 'session.inbox.cancelled' || event.type === 'session.inbox.delivered') {
          const queued = queuedInputs.get(sessionID);
          const message = queued?.get(event.data.inboxID);

          queued?.delete(event.data.inboxID);

          if (queued?.size === 0) {
            queuedInputs.delete(sessionID);
          }

          if (event.type === 'session.inbox.cancelled') {
            continue;
          }

          const ids = deliveredIDs.get(sessionID) ?? new Set<string>();

          ids.add(event.data.inboxID);
          deliveredIDs.set(sessionID, ids);

          if (message) {
            const delivered = deliveredInputs.get(sessionID) ?? [];

            delivered.push(message);
            deliveredInputs.set(sessionID, delivered);
          }
        } else if (event.type === 'session.tool.success' || event.type === 'session.tool.failed') {
          if (!event.data.executed && runtime.turns.hasPending(sessionID, event.data.id)) {
            const results = stepToolResults.get(sessionID) ?? new Map<string, BridgeToolResult>();

            results.set(event.data.id, {
              toolCallId: event.data.id,
              result:
                event.type === 'session.tool.success'
                  ? storedToolResult(event.data.content)
                  : storedToolResult(event.data.content, event.data.error),
            });
            stepToolResults.set(sessionID, results);
          }
        } else if (event.type === 'session.compaction.started') {
          if (event.data.reason === 'auto') {
            const message = pendingInputOf(deliveredInputs.get(sessionID) ?? []);
            const toolResults = [...(stepToolResults.get(sessionID)?.values() ?? [])];

            let recovery: CompactionRecovery | undefined;

            if (message) {
              recovery = { kind: 'input', message };
            } else if (toolResults.length > 0) {
              recovery = { kind: 'tool-results', results: toolResults };
            }

            pendingInputs.set(sessionID, { recovery });
            notifyInputWaiters(sessionID);
          } else {
            // The hook may finish after interruption or another compaction. Give it only its own entry to update.
            pendingInputs.set(sessionID, { recovery: undefined });
          }

          deliveredInputs.delete(sessionID);
          stepToolResults.delete(sessionID);
          compactionReasons.started(sessionID, event.data.reason);
        } else if (event.type === 'session.compaction.ended' || event.type === 'session.compaction.failed') {
          if (event.type === 'session.compaction.failed') {
            pendingInputs.delete(sessionID);
          }

          compactionReasons.finished(sessionID);
        } else if (event.type === 'session.deleted') {
          void forgetSession(sessionID);
        } else if (event.type === 'session.forked') {
          void learnFork(sessionID, event.data.parentID, event.data.boundary);
        } else if (event.type === 'session.revert.committed') {
          if (savedSessions.has(sessionID) || pendingForks.has(sessionID)) {
            const task = forgetSession(sessionID, true);

            rewinds.set(sessionID, task);

            try {
              await task;
            } finally {
              rewinds.delete(sessionID);
            }
          }
        } else if (event.type === 'session.step.started') {
          deliveredInputs.delete(sessionID);
          stepToolResults.delete(sessionID);

          // Another provider's step will never call our `doStream` to consume the recovery; our own step's `doStream`
          // clears it in `takeCompactionRecovery`, and `session.step.started` can arrive before `doStream` runs.
          if (event.data.model.providerID !== PROVIDER_ID) {
            pendingInputs.delete(sessionID);
          }
        } else {
          deliveredInputs.delete(sessionID);
          deliveredIDs.delete(sessionID);
          stepToolResults.delete(sessionID);
          pendingInputs.delete(sessionID);
          runtime.turns.interrupt(sessionID);
        }
      }
    } catch (error: unknown) {
      if (!stopEvents.signal.aborted) {
        log('stopped following session events; every compaction stays local', error);
      }
    }
  };

  // Every session `agy` opens sends the catalog again: a saved one is refreshed by the first real turn.
  const stopWatching = runtime.watchCatalog(learnCatalog);
  const stopWatchingTitles = runtime.watchTitles(learnTitle);

  const stopEvents = new AbortController();

  void watchEvents();

  const transform = (editor: ProviderEditor) => {
    editor.add({
      info: {
        id: toProviderId(PROVIDER_ID),
        name: 'Antigravity',
        activation: 'enabled',
        package: PROVIDER_PACKAGE,
      },
      models,
    });
  };

  try {
    await context.provider.transform(transform);
    await context.aisdk.hook('sdk', sdkCallback, HOOK_OPTIONS);
    await context.aisdk.hook('language', languageCallback, HOOK_OPTIONS);
    await context.session.hook('context', contextCallback, HOOK_OPTIONS);
    await context.session.hook('model.request', modelRequestCallback, HOOK_OPTIONS);
    await context.session.hook('title', titleCallback, HOOK_OPTIONS);
    await context.session.hook('compaction', compactionCallback, HOOK_OPTIONS);
    await context.session.hook('retry', retryCallback, HOOK_OPTIONS);
  } catch (error: unknown) {
    stopWatching();
    stopWatchingTitles();

    stopEvents.abort();

    await Promise.all([lease.release(), attachments.dispose()]);

    throw error;
  }

  // Showing the quota is optional: without the RPC (an older OpenCode) the provider works as before.
  try {
    usage = await registerUsage(context.rpc, {
      read: readUsage,
      session: async (sessionID, signal) => {
        const session = await runtime.existing(sessionID);

        return session && savedSessions.get(sessionID) === session.id ? session.usage?.(signal) : undefined;
      },
      now: Date.now,
      log,
    });
  } catch (error: unknown) {
    log('could not register the antigravity usage RPC', error);
  }

  if (!saved || saved.refresh) {
    // Discover missing models or replace legacy global levels. Wait within reason; a slow read carries on
    // in the background and registers the catalog when it ends.
    const discovery = runtime
      .catalog()
      .then((read) => apply(keepContextWindows(limitCatalog(read, options.models), catalog)))
      .catch((error: unknown) => log('could not read the models agy offers', error));

    await Promise.race([discovery, delay(FIRST_DISCOVERY_TIMEOUT)]);
  }

  return async () => {
    stopWatching();
    stopWatchingTitles();

    stopEvents.abort();

    // A committed cut replaces the old resume ID. Drain it before releasing storage for this location.
    await Promise.all(rewinds.values());
    await Promise.all([savingSessions, lease.release(), attachments.dispose(), usage?.dispose()]);
  };
}

function retryCallback(event: SessionHooks['retry']): void {
  // A retry would send the turn to agy again: one the user did not ask for, after agy may have run tools already.
  event.decision = { retry: false };
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds).unref();
  });
}

function log(message: string, detail?: unknown): void {
  console.warn(`[antigravity] ${message}`, detail ?? '');
}

function titleFrom(messages: SessionMessages): string {
  for (const message of messages) {
    const text = message.type === 'user' ? message.text.trim() : '';

    if (text.length > 0) {
      return text.length > TITLE_LENGTH ? `${text.slice(0, TITLE_LENGTH - 1)}…` : text;
    }
  }

  return FALLBACK_TITLE;
}
