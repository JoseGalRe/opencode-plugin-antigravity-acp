import type { AgyRuntime, AgySession, ForkSource, RequestPermission } from '../../agy/runtime/runtime.types.ts';
import type { PromptMessage } from '../ai-sdk/ai-sdk.types.ts';
import type { ModelScope } from '../models/models.types.ts';
import type { HeldFile, StageFile } from '../prompt/prompt.types.ts';
import type { BridgeToolResult, ToolMatcher, ToolRegistry } from '../tools/tools.types.ts';

/**
 * The request header that carries the OpenCode session ID to `doStream`; the `model.request` hook sets it.
 */
export const SESSION_HEADER = 'x-antigravity-session';

/**
 * The request header that carries the selected variant, which is `agy`'s thinking level; the `model.request` hook
 * sets it when a variant is selected.
 */
export const VARIANT_HEADER = 'x-antigravity-variant';

/**
 * What the model call right after a compaction should do when OpenCode sends only `<conversation-checkpoint>`.
 */
export type CompactionRecovery =
  | {
      /**
       * User input that an automatic compaction folded into its checkpoint, to start the turn with.
       */
      readonly kind: 'input';
      /**
       * The user input as one prompt message.
       */
      readonly message: PromptMessage;
    }
  | {
      /**
       * Bridged tool results from a parked turn that an automatic compaction folded into its checkpoint.
       */
      readonly kind: 'tool-results';
      /**
       * The results to hand back to the parked turn.
       */
      readonly results: readonly BridgeToolResult[];
    }
  | {
      /**
       * A manual compaction closed the parked turn; OpenCode's follow-up checkpoint step has nothing left to run.
       */
      readonly kind: 'settled';
    };

/**
 * What a language model needs to run turns.
 */
export type LanguageModelContext = {
  /**
   * The runtime that owns the `agy acp` process and its sessions.
   */
  readonly runtime: AgyRuntime;
  /**
   * The absolute directory new ACP sessions work in: the plugin's OpenCode location.
   */
  readonly directory: string;
  /**
   * Whether `agy` gets OpenCode's tools through the bridge (the `tools` option). When `false`, sessions open with no
   * MCP server and a request without new user input is refused, as before the bridge.
   */
  readonly tools: boolean;
  /**
   * Opts an interactive turn into one recovery prompt on a terminal 404. Omitted or false: report the error.
   */
  readonly autoRetry?: boolean;
  /**
   * Which models it runs (the `models` option): a model outside the scope is refused before anything reaches `agy`,
   * also one named by hand in OpenCode's config. Omitted: `gemini`.
   */
  readonly models?: ModelScope;
  /**
   * Reads OpenCode's tool registry (`context.tool.list()`), for the Code Mode catalog in the bridged `execute`'s
   * description. Omitted: the catalog leaves out the groups of tools `execute` reaches.
   */
  readonly toolRegistry?: ToolRegistry;
  /**
   * The `excludeTools` matcher: the request's tools it matches are not bridged. Omitted: only `agy`'s own tools are
   * left out.
   */
  readonly excludedTool?: ToolMatcher;
  /**
   * Decides the permission requests of the sessions this location opens, so a runtime shared by several locations
   * asks the right one.
   */
  readonly requestPermission: RequestPermission;
  /**
   * Writes an attached file `agy` has to read from disk (anything but text and images), and returns its path.
   *
   * @param file The attached file.
   *
   * @returns The absolute path `agy` is given a link to.
   *
   * @example
   * ```ts
   * stageFile: (file) => attachments.write(file),
   * ```
   */
  readonly stageFile: StageFile;
  /**
   * Hears the context window `agy` reports in a turn's `usage_update` (`size`), on every report.
   *
   * @param modelId The `agy` model that ran the turn (`gemini-4-neon`).
   * @param contextWindow The window in tokens (`1048576`).
   *
   * @example
   * ```ts
   * onContextWindow: (modelId, contextWindow) => learnContextWindow(modelId, contextWindow),
   * ```
   */
  readonly onContextWindow: (modelId: string, contextWindow: number) => void;
  /**
   * Looks up a persisted ACP session ID for an OpenCode session, so `agy` can reopen it with `session/resume` after a
   * restart. When omitted or returning `undefined`, a new session is opened unless the runtime still remembers one.
   *
   * @param sessionID The OpenCode session ID.
   *
   * @returns The saved `agy` session ID, or `undefined` when none was recorded.
   *
   * @example
   * ```ts
   * savedSessionId: (sessionID) => savedSessions.get(sessionID),
   * ```
   */
  readonly savedSessionId?: (sessionID: string) => string | undefined;
  /**
   * Looks up the `agy` conversation to fork for a forked OpenCode session that has no ACP session yet: the parent's
   * whole, or cut after the last `agy` turn the fork kept. When omitted or returning `undefined`, a new session is
   * opened.
   *
   * @param sessionID The OpenCode session ID.
   *
   * @returns The ACP session to fork and where to cut it, or `undefined`.
   *
   * @example
   * ```ts
   * forkSource: (sessionID) => pendingForks.get(sessionID),
   * ```
   */
  readonly forkSource?: (sessionID: string) => ForkSource | undefined;
  /**
   * Reads the audio and video files of the user's message being answered, as OpenCode stored them: OpenCode 2.5.0 does
   * not hand them to an `antigravity` model and sends its refusal instead. Called at most once per turn, and only when
   * the prompt carries such a refusal. When omitted, the refusal goes to `agy` as text.
   *
   * @param sessionID The OpenCode session ID.
   *
   * @returns Resolves to the files, or none when they cannot be read; it must not reject.
   *
   * @example
   * ```ts
   * heldFiles: (sessionID) => readHeldFiles(context.session, sessionID),
   * ```
   */
  readonly heldFiles?: (sessionID: string) => Promise<readonly HeldFile[]>;
  /**
   * Takes what OpenCode's compaction folded into its checkpoint (user input from an automatic compaction, bridged tool
   * results of a parked turn, or notice that a manual compaction already closed the parked turn), and forgets it.
   * Called once per model call; any call that brings its own input or tool results drops a stale recovery. Omitted:
   * nothing is recovered.
   *
   * @param sessionID The OpenCode session ID.
   * @param wait Whether the call brings nothing but OpenCode's checkpoint. Then, when the compaction is not known yet
   * (its events reach the plugin a little after OpenCode publishes them), it waits a bounded time for it.
   *
   * @returns Resolves to the recovery action, or `undefined` when none waits; it does not reject.
   *
   * @example
   * ```ts
   * takeCompactionRecovery: async (sessionID, wait) => {
   *   if (wait && !pendingInputs.has(sessionID)) {
   *     await compactionStarted(sessionID, PENDING_INPUT_TIMEOUT);
   *   }
   *
   *   const pending = pendingInputs.get(sessionID);
   *
   *   pendingInputs.delete(sessionID);
   *
   *   return pending?.recovery;
   * },
   * ```
   */
  readonly takeCompactionRecovery?: (sessionID: string, wait: boolean) => Promise<CompactionRecovery | undefined>;
  /**
   * Records the ACP session ID that `agy` opened or resumed for an OpenCode session, so later restarts can resume it.
   *
   * @param sessionID The OpenCode session ID.
   * @param agySessionId The ACP session ID `agy` returned.
   *
   * @example
   * ```ts
   * onSessionId: (sessionID, agySessionId) => learnSessionId(sessionID, agySessionId),
   * ```
   */
  readonly onSessionId?: (sessionID: string, agySessionId: string) => void;
  /**
   * Called after a turn completes, so the caller can read post-turn session metadata such as `agy`'s generated title.
   *
   * @param sessionID The OpenCode session ID.
   * @param session The ACP session that ran the turn.
   *
   * @example
   * ```ts
   * onTurnEnd: (sessionID, session) => readAgyTitle(sessionID, session),
   * ```
   */
  readonly onTurnEnd?: (sessionID: string, session: AgySession) => void;
};
