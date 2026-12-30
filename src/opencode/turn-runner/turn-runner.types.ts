import type { CallToolResult } from '../../mcp/bridge/bridge.types.ts';
import type { StreamPart } from '../ai-sdk/ai-sdk.types.ts';
import type { BridgeToolResult } from '../tools/tools.types.ts';
import type { TurnTranslator } from '../turn/turn.types.ts';
import type { PromptResponse, SessionUpdate } from '@agentclientprotocol/sdk';

/**
 * How long a model call stays open after a bridged call, in milliseconds, so calls `agy` makes together end up in the
 * same model call (the same window as opencode-claude).
 */
export const PARK_SETTLE: number = 300;

/**
 * How long a model call with bridged calls waits for `agy`'s own tool calls of the step to settle before it parks
 * anyway, in milliseconds. `agy` cuts a bridged call after 3 minutes, and a command it leaves running in the background
 * never settles, so the wait stays well under that.
 */
export const PARK_WAIT: number = 15_000;

/**
 * How long a parked turn waits for OpenCode's tool results before it is cancelled, in milliseconds (1 hour).
 */
export const PARK_TTL: number = 60 * 60 * 1_000;

/**
 * How long a new turn waits for the session's previous turn to end after cancelling it, in milliseconds. Past it the
 * previous turn is dropped and the new one goes ahead.
 */
export const PREVIOUS_TURN_TIMEOUT: number = 10_000;

/**
 * Runs the user's prompt and any opted-in continuation, passing updates on in order.
 *
 * @param onUpdate Receives each `session/update` of the turn, in order.
 * @param signal Cancels the turn (`session/cancel`) when aborted.
 * @param beginContinuation Call once with the failed response before sending `continue`. Returns false if blocked.
 *
 * @returns The final ACP response, paired with an error when the stream must fail despite a response.
 *
 * @example
 * ```ts
 * const run: RunTurn = (onUpdate, signal) => session.prompt(blocks, onUpdate, signal);
 * ```
 */
export type RunTurn = (
  onUpdate: (update: SessionUpdate) => void,
  signal: AbortSignal,
  beginContinuation: (response: PromptResponse) => boolean,
) => Promise<PromptResponse | TurnFailure>;

/**
 * A failed turn with a completed ACP prompt whose usage and fork point OpenCode can still record.
 */
export type TurnFailure = {
  /**
   * The last completed prompt, including any reported usage.
   */
  readonly response: PromptResponse;
  /**
   * The terminal warning or the failure of the continuation.
   */
  readonly error: Error;
};

/**
 * A call OpenCode runs for `agy` as the runner sees it: what to run and how to answer. Most come from the bridge (a
 * `tools/call`); an `elicitation/create` form comes as a call to OpenCode's `question` tool.
 */
export type BridgedCall = {
  /**
   * The OpenCode tool to run.
   */
  readonly name: string;
  /**
   * Its arguments.
   */
  readonly arguments: Readonly<Record<string, unknown>>;
  /**
   * Answers the MCP call; later answers are ignored.
   *
   * @param result The MCP result.
   *
   * @example
   * ```ts
   * call.respond({ content: [{ type: 'text', text: 'done' }] });
   * ```
   */
  readonly respond: (result: CallToolResult) => void;
  /**
   * Aborts when `agy` cancels the call.
   */
  readonly signal: AbortSignal;
  /**
   * `agy`'s own tool call this call runs in place of (the `ask_question` an elicitation belongs to): it is settled
   * when this call is streamed, so the model call can park. Omitted for a bridged call.
   */
  readonly replaces?: string | undefined;
};

/**
 * Timings of the runner; tests shorten them.
 */
export type TurnRunnerOptions = {
  /**
   * The settle window after a bridged call, in milliseconds; `PARK_SETTLE` by default.
   */
  readonly settle?: number;
  /**
   * How long parking waits for `agy`'s own tool calls to settle, in milliseconds; `PARK_WAIT` by default.
   */
  readonly parkWait?: number;
  /**
   * How long a parked turn waits, in milliseconds; `PARK_TTL` by default.
   */
  readonly ttl?: number;
  /**
   * How long `close` waits for a cancelled turn to end, in milliseconds; `PREVIOUS_TURN_TIMEOUT` by default.
   */
  readonly previousTurnTimeout?: number;
  /**
   * The names of the tools bridged for a session, so its turns tell `agy`'s calls to the bridge
   * (`mcp_opencode_<tool>`) from other tools. None by default.
   *
   * @param sessionID The OpenCode session.
   *
   * @returns The tool names.
   *
   * @example
   * ```ts
   * offered: (sessionID) => runtime.offered(sessionID),
   * ```
   */
  readonly offered?: (sessionID: string) => ReadonlySet<string>;
};

/**
 * Runs the ACP turns of OpenCode sessions across model calls. A turn streams into the model call that started it until
 * `agy` calls a bridged tool: the runner then ends that model call with the tool call (it parks) while the ACP turn
 * stays open, and the model call that brings the tool results back continues it. One runner serves one runtime.
 */
export type TurnRunner = {
  /**
   * Cancels the session's open turn, parked or streaming, and waits for it to end: at most
   * `PREVIOUS_TURN_TIMEOUT`, after which the turn is dropped. Resolves at once when the session has none.
   *
   * @param sessionID The OpenCode session.
   * @param abortSignal Stops waiting: the returned promise rejects with the signal's reason.
   *
   * @returns Resolves to `true` when an open turn was closed, or `false` when the session had none.
   *
   * @example
   * ```ts
   * const closed = await turns.close(sessionID, options.abortSignal);
   * await session.configure('model', modelId);
   * ```
   */
  readonly close: (sessionID: string, abortSignal?: AbortSignal) => Promise<boolean>;
  /**
   * Whether the session can accept this bridged result, including when a parked turn ended and its closing parts
   * await delivery. Safe to repeat: the lookup neither consumes a result nor resumes the turn.
   *
   * @param sessionID The OpenCode session.
   * @param toolCallId The bridged `tool-call` ID to check (`opencode-…`).
   *
   * @returns `true` for an open call or an outstanding ID from the last parked step.
   *
   * @example
   * ```ts
   * if (turns.hasPending(sessionID, event.data.id)) {
   *   rememberToolResult(sessionID, event);
   * }
   * ```
   */
  readonly hasPending: (sessionID: string, toolCallId: string) => boolean;
  /**
   * Starts an ACP turn for a session's new user input. A turn the session still has open is closed first (`close`).
   *
   * @param sessionID The OpenCode session.
   * @param run Sends the prompt.
   * @param abortSignal The model call's abort signal: aborting it cancels the ACP turn.
   * @param agySessionId The ACP session the turn runs in: the turn's last `finish` names it with the turn's
   * `messageId`, so a fork can be cut after this turn. Omitted: the `finish` names nothing.
   *
   * @returns The model call's stream, which ends with the turn or when it parks.
   *
   * @example
   * ```ts
   * const stream = await turns.start(sessionID, (onUpdate, signal) => session.prompt(blocks, onUpdate, signal), options.abortSignal, session.id);
   * ```
   */
  readonly start: (
    sessionID: string,
    run: RunTurn,
    abortSignal?: AbortSignal,
    agySessionId?: string,
  ) => Promise<ReadableStream<StreamPart>>;
  /**
   * Continues the session's parked turn with the results of the tools OpenCode ran: answers the waiting MCP calls
   * (a call of the parked step with no result here is answered with an error) and streams the rest of the turn,
   * starting with what arrived while it was parked. When no turn issued those calls (it
   * ended and was dropped, or the plugin restarted), the stream holds only a `finish` with `stop`.
   *
   * @param sessionID The OpenCode session.
   * @param results The tool results the prompt ends with.
   * @param abortSignal The model call's abort signal: aborting it cancels the ACP turn.
   *
   * @returns The model call's stream.
   *
   * @example
   * ```ts
   * return { stream: turns.resume(sessionID, toolResultsOf(options.prompt), options.abortSignal) };
   * ```
   */
  readonly resume: (
    sessionID: string,
    results: readonly BridgeToolResult[],
    abortSignal?: AbortSignal,
  ) => ReadableStream<StreamPart>;
  /**
   * Takes a bridged call for a session: streams it as a tool call and parks the model call after the settle window,
   * once `agy`'s own tool calls of the step have their results, or after `PARK_WAIT` with those still running settled
   * as running in `agy`. With no open turn for the session, the call is answered with an error at once. When `agy`
   * cancels the call before OpenCode answers it (its 3-minute limit), the whole ACP turn is cancelled and ends with an
   * error that names the call and says why; its output so far waits for the model call that brings the late result.
   *
   * @param sessionID The OpenCode session.
   * @param call The call.
   *
   * @example
   * ```ts
   * turns.call(incoming.sessionID, incoming);
   * ```
   */
  readonly call: (sessionID: string, call: BridgedCall) => void;
  /**
   * Cancels the session's turn when it is parked: OpenCode stopped the session while it ran a tool, so no model call
   * is left to abort. A streaming turn is left alone (its model call's abort signal cancels it).
   *
   * @param sessionID The OpenCode session.
   *
   * @example
   * ```ts
   * turns.interrupt(event.data.sessionID);
   * ```
   */
  readonly interrupt: (sessionID: string) => void;
  /**
   * Records why OpenCode refused the permission for one of `agy`'s tool calls in the session's open turn, so the
   * call's failed result shows the reason. Does nothing when the session has no open turn.
   *
   * @param sessionID The OpenCode session.
   * @param toolCallId `agy`'s ID for the call, from `session/request_permission`.
   * @param reason What OpenCode said.
   *
   * @example
   * ```ts
   * turns.refuse(sessionID, request.toolCall.toolCallId, refusalReason(error));
   * ```
   */
  readonly refuse: (sessionID: string, toolCallId: string, reason: string) => void;
  /**
   * Cancels every turn and stops the timers. Safe to call more than once.
   *
   * @example
   * ```ts
   * turns.dispose();
   * ```
   */
  readonly dispose: () => void;
};

/**
 * The model call a turn streams into.
 */
export type TurnSink = {
  /**
   * Streams one part.
   *
   * @param part The part.
   *
   * @example
   * ```ts
   * sink.enqueue({ type: 'text-delta', id: 'text-1', delta: 'Hi' });
   * ```
   */
  readonly enqueue: (part: StreamPart) => void;
  /**
   * Ends the model call's stream and forgets its abort signal. Safe to call more than once.
   *
   * @example
   * ```ts
   * sink.close();
   * ```
   */
  readonly close: () => void;
};

/**
 * The state of one ACP turn that may span several model calls.
 */
export type LiveTurn = {
  /**
   * The OpenCode session.
   */
  readonly sessionID: string;
  /**
   * The turn's translator, kept across model calls.
   */
  readonly translator: TurnTranslator;
  /**
   * Cancels the ACP turn.
   */
  readonly controller: AbortController;
  /**
   * Bridged calls waiting for OpenCode's result, by the tool call ID streamed for them.
   */
  readonly pending: Map<string, BridgedCall>;
  /**
   * Every tool call ID streamed for the turn, answered or not, so a late result still finds its turn.
   */
  readonly issued: Set<string>;
  /**
   * The bridged calls the last parked model call handed to OpenCode, which the resuming model call must answer.
   */
  readonly awaiting: Set<string>;
  /**
   * Parts produced while no model call was open, streamed when the next one attaches.
   */
  readonly buffer: StreamPart[];
  /**
   * Settles once `session/prompt` has returned or failed.
   */
  readonly done: Promise<void>;
  /**
   * The model call the turn streams into; `undefined` while parked.
   */
  sink: TurnSink | undefined;
  /**
   * Whether the ACP turn has ended; its closing parts are then in `buffer` or already streamed.
   */
  ended: boolean;
  /**
   * Whether the settle window ended while `agy`'s own tool calls were unsettled: the turn parks once they settle, or
   * when `PARK_WAIT` runs out.
   */
  parkWaiting: boolean;
  /**
   * Why the runner cancelled the turn, for the error its end streams (`agy` cut a bridged call, `close`, an abort);
   * `undefined` until it does. The first cause stays.
   */
  cause: string | undefined;
  /**
   * Set after a refusal or tool failure. Even if `agy` subsequently reports a 404, never continue automatically.
   */
  continuationBlocked: boolean;
  /**
   * Whether the turn was cancelled because `agy` cut a parked call: it is kept, ended, for the late result's model call.
   */
  keep: boolean;
  /**
   * The deadline from the first bridged call of this step, even if later calls extend the settle window.
   */
  parkTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * The settle window's timer, reset by each bridged call until the step parks.
   */
  settleTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * The parked-turn timer, while parked.
   */
  ttlTimer: ReturnType<typeof setTimeout> | undefined;
};
