import type { CallToolResult } from '../../mcp/bridge/bridge.types.ts';
import type { CallOptions, PromptMessage } from '../ai-sdk/ai-sdk.types.ts';
import type { Plugin } from '@opencode/plugin';

/**
 * OpenCode tools never offered to `agy` through the bridge: `agy` has its own for reading, writing, editing (`patch`
 * too), searching, commands, subagents and the web (decided 2026-12-02; `subagent` added 2026-12-21). Every other tool
 * OpenCode offers passes.
 */
export const AGY_OWN_TOOLS: ReadonlySet<string> = new Set([
  'read',
  'write',
  'edit',
  'glob',
  'grep',
  'shell',
  'bash',
  'subagent',
  'webfetch',
  'websearch',
  'patch',
]);

/**
 * The prefix `agy` gives the bridge's tools in permission requests and tool call updates (`mcp_opencode_skill`). When
 * more than one session in the same `agy acp` process registers the `opencode` server with different arguments, `agy`
 * inserts an 8-hex-character hash suffix (`mcp_opencode_<8-hex>_<tool>`).
 */
export const BRIDGED_TOOL_PREFIX = 'mcp_opencode_';

/**
 * One tool OpenCode offers in a request, as `doStream` gets it.
 */
export type OfferedTool = NonNullable<CallOptions['tools']>[number];

/**
 * Tells whether a tool is left out of the bridge (the `excludeTools` option), built by `toolMatcher`.
 *
 * @param tool The tool's ID, and its Code Mode namespace when it has one.
 *
 * @returns `true` when one of the patterns matches the ID or the namespace.
 *
 * @example
 * ```ts
 * const excluded = toolMatcher(['review_*']);
 * excluded({ id: 'review_submit' }); // true
 * ```
 */
export type ToolMatcher = (tool: ToolIdentity) => boolean;

/**
 * What `excludeTools` patterns are matched against.
 */
export type ToolIdentity = {
  /**
   * The tool's ID (`skill`, `mdn_mozilla_search`).
   */
  readonly id: string;
  /**
   * Its Code Mode namespace (`mdn_mozilla`, `opencode.session`); missing or `undefined` when it has none.
   */
  readonly namespace?: string | undefined;
};

/**
 * A tool result part of the prompt's tool message.
 */
export type ToolResultPart = Extract<Extract<PromptMessage, { role: 'tool' }>['content'][number], { type: 'tool-result' }>;

/**
 * What OpenCode's tool returned, as the AI SDK carries it.
 */
export type ToolResultOutput = ToolResultPart['output'];

/**
 * One item of a `content` tool output.
 */
export type ToolResultContent = Extract<ToolResultOutput, { type: 'content' }>['value'][number];

/**
 * The result of a tool OpenCode ran for a bridged call, ready for MCP.
 */
export type BridgeToolResult = {
  /**
   * The ID the bridged `tool-call` part carried.
   */
  readonly toolCallId: string;
  /**
   * The answer for the waiting `tools/call`.
   */
  readonly result: CallToolResult;
};

/**
 * One content item on an OpenCode tool result event (`session.tool.success`, `session.tool.failed`) or stored
 * assistant tool part (`ctx.session.context`).
 */
export type StoredToolContent =
  | {
      /**
       * Plain text output from the tool.
       */
      readonly type: 'text';
      /**
       * The output text.
       */
      readonly text: string;
    }
  | {
      /**
       * A file returned by the tool.
       */
      readonly type: 'file';
      /**
       * The file's URI or data URL.
       */
      readonly uri: string;
      /**
       * Its media type.
       */
      readonly mime: string;
      /**
       * Its filename, when OpenCode recorded one; `null` or `undefined` when unnamed.
       */
      readonly name?: string | null | undefined;
    };

/**
 * The structured error OpenCode attaches to a failed tool event (`session.tool.failed`) or stored tool part.
 */
export type StoredToolError = {
  /**
   * OpenCode's error type (`tool.execution`, `permission.denied`, …).
   */
  readonly type: string;
  /**
   * The human-readable error message; empty falls back to `type`.
   */
  readonly message: string;
};

/**
 * The fixed texts the plugin gives `agy` about OpenCode's tools: the rules appended to its system prompt for a session
 * with the bridge (`opening` and `closing`, `_meta.antigravity.systemPrompt.append` on `session/new`), and the fixed
 * lines of the Code Mode catalog in `execute`'s description (`codemode` and `search`). Binding (terms of service): they
 * leave tool choice and the agent loop with `agy`, never ask it to hand its work to
 * OpenCode, and carry nothing of OpenCode's system prompt, instructions or conversation. The catalog's group lines come
 * from OpenCode's tool registry.
 */
export const TOOLS_PROMPT: ToolsPromptText = {
  opening: [
    'The `opencode` MCP server (tools named `mcp_opencode_<tool>`) belongs to OpenCode, the editor the user talks to you through.',
    'Prefer the editor’s tools as your default choice when they are suitable for the task.',
    'Before selecting a built-in alternative, consider the editor’s available capabilities, including those accessible through Code Mode.',
    'Discover relevant tools when needed; do not assume they are unavailable simply because they are not directly listed.',
    'When both alternatives are suitable, favor the editor’s specialized tools, especially for workspace operations, context management and interactive experiences.',
    'Use your own tools when they are better suited or when no appropriate editor capability is available.',
    'You retain control of planning, tool selection and execution.',
    'Respect permissions and cancellations. Never switch tools to bypass a restriction or repeat a denied action.',
    'For credentials, prefer a private secret form if available. Never ask for secret values in chat or ordinary questions, put them in tool arguments or display them.',
    'For visual previews and rich choices, prefer the editor’s rendering tools. If a simple choice will do, show the labeled previews without waiting for input, then ask which one with your own `ask_question`. Do not ask twice or replace a permission prompt.',
    'For large logs or documents you need to query repeatedly, prefer a workspace index if offered: reuse an existing source or index it once, then retrieve only relevant excerpts. Never index secrets.',
    'When it offers `execute`, that tool’s description lists what its code can reach.',
  ].join(' '),
  closing: [
    'Use editor agents only when the user asks for one, not to hand off your own work.',
    'Do not create schedules, automations or other background or automated runs.',
    'For ordinary questions use your own `ask_question` tool: OpenCode shows its question form and waits for the answer.',
    'MCP calls waiting for the user (cards, forms) fail after 3 minutes.',
  ].join(' '),
  codemode: 'The code can also call these tools through `tools.<path>`:',
  search: [
    '`await search("<words>")` in the code finds the tools not listed here;',
    'each result’s `path` is the expression to call, such as `await tools.ns.tool_name({ … })`.',
  ].join(' '),
};

/**
 * The rules appended to `agy`'s system prompt for a session with the bridge when the `toolsPrompt` option is `true`:
 * the same text for every session, so a session never misses tools registered after it opened.
 */
export const TOOLS_RULES: string = `${TOOLS_PROMPT.opening}\n${TOOLS_PROMPT.closing}`;

/**
 * The default most characters of the Code Mode catalog in `execute`'s description (the `catalogLimit` option). Over
 * it, the catalog's lines lose their sentences, then whole lines go from the end, counted by a last line; the heading
 * and the `search` line always stay.
 */
export const CATALOG_LIMIT: number = 4_096;

/**
 * The longest Code Mode line, in characters; longer ones end with `…`.
 */
export const TOOL_LINE_LIMIT: number = 160;

/**
 * The most members a Code Mode group line names; the rest are counted (`+3`).
 */
export const GROUP_MEMBER_LIMIT: number = 8;

/**
 * The fixed texts about OpenCode's tools: the appended rules and the fixed lines of the Code Mode catalog.
 */
export type ToolsPromptText = {
  /**
   * The rules' opening: whose tools these are, when to prefer them, to keep `agy`'s own for files, search, commands
   * and the web, and that `execute`'s description holds the Code Mode catalog.
   */
  readonly opening: string;
  /**
   * The rules' closing: agents only on request, no background or automated runs, and questions through `agy`'s own
   * `ask_question` (outside the MCP deadline), since OpenCode's tools that wait for the user fail after 3
   * minutes.
   */
  readonly closing: string;
  /**
   * The catalog's heading, written when at least one group exists, even when every group line is cut to fit.
   */
  readonly codemode: string;
  /**
   * How to find, inside `execute`, the Code Mode tools the catalog does not list: written when the bridged
   * `execute`'s description names its `` `search` `` function (OpenCode 2.4.5, whose own catalog is partial and which
   * `agy` never sees), with or without the groups. Never cut to fit.
   */
  readonly search: string;
};

/**
 * One tool of OpenCode's registry, as `context.tool.list()` returns it (OpenCode 2.4.3).
 */
export type RegisteredTool = Awaited<ReturnType<Plugin.Context['tool']['list']>>[number];

/**
 * One tool of OpenCode's registry, reduced to what the appended text needs.
 */
export type RegistryTool = {
  /**
   * The tool's effective name (`mdn_mozilla_search`), also its Code Mode path.
   */
  readonly id: string;
  /**
   * Its description, from the plugin that registered it.
   */
  readonly description: string;
  /**
   * Its Code Mode namespace (`mdn_mozilla`, `opencode.session`); `undefined` when it has none.
   */
  readonly namespace: string | undefined;
  /**
   * Where it is offered: `direct` only as a tool of its own, `codemode` only inside `execute`, `pinned` in both.
   */
  readonly reach: 'direct' | 'codemode' | 'pinned';
};

/**
 * Reads OpenCode's tool registry for a new session's appended text. Plugins register tools late (55 tools after 90 s
 * against 22 at setup, OpenCode 2.4.3), so it is called for each new session, never cached.
 *
 * @returns The registered tools.
 *
 * @example
 * ```ts
 * const registry: ToolRegistry = async () => (await context.tool.list()).map(toRegistryTool);
 * ```
 */
export type ToolRegistry = () => Promise<readonly RegistryTool[]>;

/**
 * One Code Mode line of the appended text under construction.
 */
export type CodemodeLine = {
  /**
   * The line without its sentence: `- <group>: <members>` (`- mdn_mozilla: get-compat, get-doc, search`, at most
   * `GROUP_MEMBER_LIMIT` members and `+N`), or `- <id>` for a group of one tool.
   */
  readonly text: string;
  /**
   * The first sentence of the tool's description, for a group of one tool; empty for larger groups, whose namespace
   * descriptions `context.tool.list()` does not return.
   */
  readonly sentence: string;
};
