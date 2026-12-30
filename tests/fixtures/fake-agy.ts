// A stand-in for `agy acp`: an ACP server on stdio shaped like agy 1.5.16. `session/new` offers Gemini, Claude
// and GPT-OSS models and the thinking levels; each turn thinks, runs one tool and answers with the prompt's text.
// `terminal-404` simulates a mid-turn 404: partial text, then agy's standalone `\n⚠ ...\n` chunk on a fresh step.
// A prompt containing "permission" asks for permission first and reports the outcome; a refused command also fails
// its call `perm-1` with agy's "user denied" text ("bridged-permission" asks it
// for `mcp_opencode_skill`, `mcp_opencode_b4823f84_skill` when `disambiguated`, or `mcp_opencode_db_query` when the
// prompt also says `db_query`); a leading `/compact`
// compacts. Right after `session/new` it announces its slash commands, as agy does. It reports the arguments it was
// started with in `initialize`, and the options set on a session in its answer. Like agy 1.5.27 it advertises
// `promptCapabilities.audio`, `sessionCapabilities.fork` and `_meta.antigravity.systemPrompt.append` (none of them
// with `FAKE_AGY_NO_APPEND=1`); `session/fork` copies a session's options and appends, and a prompt containing
// `show-fork` answers with the session it was forked from (`forked from: none`). Like agy 1.5.28, message chunks carry
// `messageId` `step-<n>` (`step-1`, `step-3`, … plus one step per configuration change). A prompt containing `drop-session` makes
// it let go of the session and its options (`lose-session`: for good), answering -32002 until resumed, like agy 1.5.29.
// `session/fork` with
// `_meta.jetbrains.air.fork.messageId` cuts the copy after that step (`forked from: <id> at step-1`), rejecting an
// unknown one with -32602; a prompt containing `show-append` answers
// with every append `session/new` and `session/resume` carried for the session in this process (`append: none`), and
// one containing `show-tools` with what its MCP servers listed (`tools: mcp_<server>_<tool>: <description> || …`).
//
// Like agy 1.5.20 it starts the stdio `mcpServers` of `session/new` and `session/resume` (initialize, tools/list) and
// stops them on `session/close`. A prompt containing `use-opencode:<tool>` (optionally followed by a JSON object of
// arguments) calls `<tool>` on the `opencode` server: a pending `tool_call` named `mcp_opencode_<tool>` (or
// `mcp_opencode_b4823f84_<tool>` when the prompt also says `disambiguated`), a permission
// request, then `tools/call` with agy's `_meta`; the turn ends with `tool result: <text>`. `twice` makes the same call
// again after the first answer (`tool result: <first> | <second>`). `parallel` starts both calls together.
// `mcp-timeout:<ms>` cuts the call after that long,
// as agy's 3-minute limit does (`notifications/cancelled`); a `session/cancel` within 200 ms ends the turn
// `cancelled`, otherwise it goes on. `manual-mcp` makes the call through a server started like one from
// `mcp_config.json`: the `opencode` entry's command and script with the bridge flag, none of its socket, session or
// token, and this process's environment.
// `session/cancel` during a call cancels it and ends the turn.
//
// A prompt containing `ask-question` uses agy's own `ask_question` like agy 1.5.29: a `tool_call` named `ask_question`,
// then, when the client advertised `elicitation.form`, an `elicitation/create` form of two fields (a single choice A/B
// and a multi-select Red/Green/Blue, each with its `_other`) and the answer `answer: <JSON>`; without the capability,
// or when the client answers with an error, `asked in chat`. `ask-question:<JSON>` asks that schema instead;
// `request-scoped` sends the form with a `requestId` instead of the session; `no-tool-call` sends it without a
// `toolCallId` and reports no `tool_call`, as a form not tied to a tool would.
//
// Started as `usage --json` it prints the account's quota like agy 1.5.27 and exits instead. `FAKE_AGY_USAGE` changes
// the answer: `api-key` answers as agy does with a Gemini API key (status `ERROR`, exit code 2), `fail` writes an error
// to stderr and exits 1, `text` prints something that is not JSON, `empty` prints nothing.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { Readable, Writable } from 'node:stream';

import { RequestError } from '@agentclientprotocol/sdk';
import { agent, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk/unstable';

import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  ElicitationSchema,
  McpServer,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionNotification,
  SessionUpdate,
} from '@agentclientprotocol/sdk/unstable';
import type { ChildProcess } from 'node:child_process';

type AcpClient = {
  notify: (method: 'session/update', params: SessionNotification) => Promise<void>;
  request: {
    (method: 'session/request_permission', params: RequestPermissionRequest): Promise<RequestPermissionResponse>;
    (method: 'elicitation/create', params: CreateElicitationRequest): Promise<CreateElicitationResponse>;
  };
};

type McpClient = {
  name: string;
  server: McpServer;
  tools: Promise<Array<{ name: string; description: string }>>;
  request: (method: string, params: Record<string, unknown>) => { id: number; answer: Promise<Record<string, unknown>> };
  notify: (method: string, params: Record<string, unknown>) => void;
  child: ChildProcess;
};

if (process.argv[2] === 'usage') {
  const mode = process.env.FAKE_AGY_USAGE;

  const quota = {
    conversation_id: '',
    status: 'SUCCESS',
    response: 'Gemini Models\tWeekly Limit Remaining\t54%\t2026-12-13T19:03:43Z\n',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            description: 'Models within this group: Gemini 4 Neon, Gemini 4 Carbon',
            buckets: [
              {
                id: 'gemini-weekly',
                name: 'Weekly Limit Remaining',
                description: 'You have used some of your weekly limit.',
                window: 'weekly',
                remaining_fraction: 0.54,
                reset_time: '2026-12-13T19:03:43Z',
              },
              { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1 },
              { id: 'broken', name: 'Broken', window: '5h', remaining_fraction: 2 },
            ],
          },
          {
            name: 'Claude and GPT models',
            buckets: [{ id: '3p-weekly', name: 'Weekly', window: 'weekly', remaining_fraction: 1, reset_time: '' }],
          },
          { name: 'Broken group' },
        ],
      },
    },
  };

  if (mode === 'fail') {
    process.stderr.write('\nnot signed in: run agy to sign in\n');
    process.exitCode = 1;
  } else if (mode === 'api-key') {
    process.stdout.write(
      JSON.stringify({ status: 'ERROR', response: 'Quota is not available with a Gemini API key; see AI Studio.' }),
    );
    process.exitCode = 2;
  } else if (mode === 'empty') {
    process.exitCode = 0;
  } else if (mode === 'text') {
    process.stdout.write('Gemini Models 54%\n');
  } else {
    process.stdout.write(JSON.stringify(quota));
  }

  await new Promise<void>((resolve) => {
    process.stdout.end(resolve);
  });

  process.exit();
}

const input = Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>;
const output = Writable.toWeb(process.stdout) as WritableStream<Uint8Array>;
const options = new Map<string, Map<string, string>>();
const sessionInfo = new Map<string, { cwd: string; title?: string }>();

const mcp = new Map<string, McpClient[]>();
const appends = new Map<string, string[]>();
const forks = new Map<string, string>();
const prompts = new Map<string, AbortController>();

// Like agy 1.5.28, the steps of each session's conversation: a turn's message chunks carry `step-<n>`, its last step.
const steps = new Map<string, number>();

// Sessions this process let go of on its own after a `drop-session` prompt, until resumed (`lose-session`: for good,
// resuming does not bring them back): like agy 1.5.29 with a session it does not have open, it answers their prompts
// and options with -32002 `Session not found`.
const dropped = new Set<string>();
const lost = new Set<string>();

function assertOpen(sessionId: string): void {
  if (dropped.has(sessionId) || lost.has(sessionId)) {
    throw new RequestError(-32_002, `Session not found: ${sessionId}`);
  }
}

function stamped(sessionId: string, value: SessionUpdate): SessionUpdate {
  return value.sessionUpdate === 'agent_message_chunk' || value.sessionUpdate === 'agent_thought_chunk'
    ? { ...value, messageId: `step-${steps.get(sessionId) ?? 0}` }
    : value;
}

function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object' ? Reflect.get(value, key) : undefined;
}

// The step a fork is cut after, from `_meta.jetbrains.air.fork.messageId`: `undefined` copies the whole conversation.
function forkCut(sessionId: string, meta: unknown): number | undefined {
  const messageId = field(field(field(field(meta, 'jetbrains'), 'air'), 'fork'), 'messageId');

  if (messageId === undefined || messageId === '') {
    return undefined;
  }

  const step = typeof messageId === 'string' ? /^step-(\d+)$/.exec(messageId) : null;
  const cut = step ? Number(step[1]) : Number.NaN;

  if (!(cut >= 1 && cut <= (steps.get(sessionId) ?? 0))) {
    throw RequestError.invalidParams({ messageId }, 'unknown fork messageId');
  }

  return cut;
}

let sessions = 0;

// Whether the client advertised form elicitation in `initialize`.
let elicitation = false;

// The form `ask-question` asks, shaped like agy 1.5.29's.
const QUESTION_SCHEMA: ElicitationSchema = {
  type: 'object',
  properties: {
    q1: {
      type: 'string',
      title: 'Pick a letter',
      oneOf: [
        { const: '1', title: 'A' },
        { const: '2', title: 'B' },
      ],
    },
    q1_other: { type: 'string', title: 'Other', description: 'Optional free-form answer to: Pick a letter' },
    q2: {
      type: 'array',
      title: 'Pick colors',
      items: {
        anyOf: [
          { const: '1', title: 'Red' },
          { const: '2', title: 'Green' },
          { const: '3', title: 'Blue' },
        ],
      },
    },
    q2_other: { type: 'string', title: 'Other', description: 'Optional free-form answer to: Pick colors' },
  },
};

async function askQuestion(
  sessionId: string,
  schema: ElicitationSchema,
  update: (value: SessionUpdate) => Promise<void>,
  client: AcpClient,
  text: string,
): Promise<{ stopReason: 'end_turn' }> {
  const toolCallId = `ask-${sessionId}`;

  const tied = !text.includes('no-tool-call');

  if (tied) {
    await update({
      sessionUpdate: 'tool_call',
      toolCallId,
      name: 'ask_question',
      title: 'Run ask_question',
      kind: 'other',
      status: 'in_progress',
      rawInput: { questions: [] },
    });
  }

  let answer = 'asked in chat';

  if (elicitation) {
    try {
      const response = await client.request('elicitation/create', {
        ...(text.includes('request-scoped') ? { requestId: 1 } : { sessionId }),
        ...(tied ? { toolCallId } : {}),
        mode: 'form',
        message: 'The agent has a question.',
        requestedSchema: schema,
      });

      answer = `answer: ${JSON.stringify(response)}`;
      if (tied) {
        await update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
      }
    } catch {
      // agy asks in the chat when the client refuses the form.
    }
  }

  await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: answer } });

  return { stopReason: 'end_turn' };
}

function startMcp(server: McpServer, env: Record<string, string | undefined>): McpClient {
  const stdio = server as { name: string; command: string; args: string[] };
  const child = spawn(stdio.command, stdio.args, { env, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map<number, (message: Record<string, unknown>) => void>();

  let next = 0;

  child.on('error', () => {});
  child.stdin.on('error', () => {});

  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line) as Record<string, unknown>;

    waiting.get(message['id'] as number)?.(message);
    waiting.delete(message['id'] as number);
  });

  const request = (method: string, params: Record<string, unknown>) => {
    next += 1;

    const id = next;
    const answer = new Promise<Record<string, unknown>>((resolve) => waiting.set(id, resolve));

    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);

    return { id, answer };
  };

  const notify = (method: string, params: Record<string, unknown>) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  };

  // Like agy 1.5.20: discovery first, then the MCP handshake and the tool list.
  const tools = (async () => {
    await request('server/discover', {}).answer;
    await request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'fake-agy', version: '0' },
    }).answer;
    notify('notifications/initialized', {});

    const listed = await request('tools/list', {}).answer;
    const result = listed['result'] as { tools: Array<{ name: string; description?: string }> };

    return result.tools.map((tool) => ({ name: tool.name, description: tool.description ?? '' }));
  })();

  return { name: stdio.name, server, tools, request, notify, child };
}

function recordAppend(sessionId: string, meta: Record<string, unknown> | null | undefined): void {
  const antigravity = meta?.['antigravity'] as { systemPrompt?: { append?: unknown } } | undefined;
  const append = antigravity?.systemPrompt?.append;

  if (typeof append === 'string') {
    appends.set(sessionId, [...(appends.get(sessionId) ?? []), append]);
  }
}

function startServers(sessionId: string, servers: readonly McpServer[]): void {
  const started = servers
    .filter((server) => !('type' in server))
    .map((server) => {
      const env = Object.fromEntries(('env' in server ? server.env : []).map((entry) => [entry.name, entry.value]));

      return startMcp(server, { ...process.env, ...env });
    });

  mcp.set(sessionId, [...(mcp.get(sessionId) ?? []), ...started]);
}

function stopServers(sessionId: string): void {
  for (const client of mcp.get(sessionId) ?? []) {
    client.child.kill('SIGTERM');
  }

  mcp.delete(sessionId);
}

process.on('exit', () => {
  for (const sessionId of mcp.keys()) {
    stopServers(sessionId);
  }
});

process.stderr.write(`fake-agy started with: ${process.argv.slice(2).join(' ')}\n`);

function configOptions(sessionId: string) {
  const selected = options.get(sessionId);
  const model = selected?.get('model') ?? 'gemini-4-neon';

  return [
    {
      id: 'model',
      name: 'Model',
      type: 'select' as const,
      currentValue: model,
      options: [
        { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
        { value: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
        { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
        { value: 'gpt-oss-120b-medium', name: 'GPT-OSS 120B (Medium)' },
      ],
    },
    {
      id: 'thought_level',
      name: 'Thinking Level',
      type: 'select' as const,
      currentValue: selected?.get('thought_level') ?? 'high',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' },
        ...(model === 'gemini-4-neon' ? [{ value: 'xhigh', name: 'Extra high' }] : []),
      ],
    },
  ].filter((option) => option.id !== 'thought_level' || model !== 'gpt-oss-120b-medium');
}

function sessionOptions(sessionId: string) {
  const config = configOptions(sessionId);
  const modelIds = [
    'gemini-4-neon-high',
    'gemini-4-neon-low',
    'gemini-4-neon-xhigh',
    'gemini-3.8-flash-low',
    'gemini-3.8-flash-high',
    'claude-opus-5-5-low',
    'claude-opus-5-5-high',
    'gpt-oss-120b-medium',
  ];

  const current = config.map((option) => option.currentValue).join('-');

  return {
    configOptions: config,
    models: {
      currentModelId: current,
      availableModels: modelIds.map((modelId) => ({ modelId, name: modelId })),
    },
  };
}

agent()
  .onRequest('initialize', ({ params }) => {
    elicitation = params.clientCapabilities?.elicitation?.form != null;

    return {
      protocolVersion: PROTOCOL_VERSION,
      // Like agy 1.5.27, unless the test turns it off: then like an agy older than 1.5.20.
      ...(process.env['FAKE_AGY_NO_APPEND'] === '1'
        ? {}
        : {
            agentCapabilities: {
              promptCapabilities: { image: true, audio: true, embeddedContext: true },
              sessionCapabilities: { fork: {} },
              _meta: { antigravity: { tier: true, systemPrompt: { append: true } } },
            },
          }),
      agentInfo: { name: 'Fake ACP Server', version: process.env['FAKE_AGY_VERSION'] ?? '1.5.32' },
      _meta: { args: process.argv.slice(2), cwd: process.cwd() },
    };
  })
  .onRequest('session/new', ({ params, client }) => {
    sessions += 1;

    const sessionId = `fake-session-${process.pid}-${sessions}`;

    // Like agy, the commands come right after the session: its own and the user's skills.
    setTimeout(() => {
      void client.notify('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: [
            { name: 'usage', description: 'Show session usage.' },
            { name: 'compact', description: 'Compact the conversation now.' },
            { name: 'schedule', description: 'Run an instruction on a recurring schedule.' },
            { name: 'code-review', description: 'Review the changes since a fixed point.' },
          ],
        },
      });
    }, 0);

    options.set(
      sessionId,
      new Map([
        ['model', 'gemini-4-neon'],
        ['thought_level', 'high'],
      ]),
    );

    sessionInfo.set(sessionId, { cwd: params.cwd });
    recordAppend(sessionId, params._meta);
    startServers(sessionId, params.mcpServers);

    return {
      sessionId,
      _meta: { cwd: params.cwd },
      ...sessionOptions(sessionId),
    };
  })
  .onRequest('session/list', ({ params }) => {
    const listed = [...sessionInfo.entries()]
      .filter(([, info]) => !params.cwd || info.cwd === params.cwd)
      .map(([sessionId, info]) => ({
        sessionId,
        cwd: info.cwd,
        ...(info.title === undefined ? {} : { title: info.title }),
      }));

    return { sessions: listed };
  })
  .onRequest('session/resume', ({ params }) => {
    if (!params.sessionId.startsWith('fake-session-')) {
      throw new Error(`Failed to read session ${params.sessionId}`);
    }

    dropped.delete(params.sessionId);
    startServers(params.sessionId, params.mcpServers ?? []);
    recordAppend(params.sessionId, params._meta);

    if (!options.has(params.sessionId)) {
      options.set(
        params.sessionId,
        new Map([
          ['model', 'gemini-4-neon'],
          ['thought_level', 'high'],
        ]),
      );
    }

    return {
      _meta: { cwd: params.cwd, resumed: true },
      ...sessionOptions(params.sessionId),
    };
  })
  .onRequest('session/fork', ({ params }) => {
    if (!params.sessionId.startsWith('fake-session-')) {
      throw new Error(`Failed to read session ${params.sessionId}`);
    }

    const cut = forkCut(params.sessionId, params._meta);

    sessions += 1;

    const sessionId = `fake-session-${process.pid}-${sessions}`;

    forks.set(sessionId, cut === undefined ? params.sessionId : `${params.sessionId} at step-${cut}`);
    steps.set(sessionId, cut ?? steps.get(params.sessionId) ?? 0);
    options.set(sessionId, new Map(options.get(params.sessionId) ?? [['model', 'gemini-4-neon']]));
    appends.set(sessionId, [...(appends.get(params.sessionId) ?? [])]);
    sessionInfo.set(sessionId, { cwd: params.cwd });
    startServers(sessionId, params.mcpServers ?? []);

    return {
      sessionId,
      ...sessionOptions(sessionId),
    };
  })
  .onRequest('session/close', ({ params }) => {
    stopServers(params.sessionId);
    options.delete(params.sessionId);
    sessionInfo.delete(params.sessionId);
  })
  .onRequest('session/set_config_option', ({ params }) => {
    assertOpen(params.sessionId);

    if ('value' in params && typeof params.value === 'string') {
      if (
        params.configId === 'thought_level' &&
        !configOptions(params.sessionId).some(
          (option) => option.id === 'thought_level' && option.options.some(({ value }) => value === params.value),
        )
      ) {
        throw RequestError.invalidParams({}, 'Thinking level is not offered for this model');
      }

      steps.set(params.sessionId, (steps.get(params.sessionId) ?? -1) + 1);
      options.get(params.sessionId)?.set(params.configId, params.value);

      if (params.configId === 'model' && params.value === 'gemini-3.8-flash') {
        options.get(params.sessionId)?.set('thought_level', 'low');
      }

      if (params.configId === 'model' && params.value === 'gpt-oss-120b-medium') {
        options.get(params.sessionId)?.delete('thought_level');
      }
    }

    return {
      configOptions: configOptions(params.sessionId),
    };
  })
  .onRequest('session/prompt', async ({ params, client }) => {
    const { sessionId } = params;

    assertOpen(sessionId);

    const text = params.prompt.map((block) => (block.type === 'text' ? block.text : `[${block.type}]`)).join(' ');
    const selected = Object.fromEntries(options.get(sessionId) ?? []);

    if (text === '/usage') {
      await client.notify('session/update', { sessionId, update: { sessionUpdate: 'usage_update', used: 125, size: 1000 } });

      if (selected['model'] === 'gemini-3.8-flash') {
        await client.notify('session/update', {
          sessionId,
          update: { sessionUpdate: 'available_commands_update', availableCommands: [] },
        });

        return { stopReason: 'cancelled' };
      }

      for (const chunk of ['### Session\n- Context: 125 / 1000 tokens (13%)\n', '- Total tokens: 2456\n\n### Quota\n']) {
        await client.notify('session/update', {
          sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } },
        });
      }

      return { stopReason: 'end_turn' };
    }

    // The session is let go of once this turn ends, with its options; `lose-session` for good.
    if (text.includes('drop-session') || text.includes('lose-session')) {
      (text.includes('lose-session') ? lost : dropped).add(sessionId);
      options.delete(sessionId);

      return { stopReason: 'end_turn' };
    }

    // The user's message is one step, the answer the next.
    steps.set(sessionId, (steps.get(sessionId) ?? -1) + 2);

    const update = (value: SessionUpdate) => client.notify('session/update', { sessionId, update: stamped(sessionId, value) });

    if (text === 'terminal-404') {
      await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Partial answer.' } });

      steps.set(sessionId, (steps.get(sessionId) ?? 1) + 2);

      await update({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: '\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n' },
      });
      await update({ sessionUpdate: 'usage_update', used: 123, size: 1_048_576 });

      return { stopReason: 'end_turn' };
    }

    // The session this one was forked from in this process, if any.
    if (text.includes('show-fork')) {
      await update({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: `forked from: ${forks.get(sessionId) ?? 'none'}` },
      });

      return { stopReason: 'end_turn' };
    }

    // What this process was asked to append to the session's system prompt, every copy (`session/resume` adds one).
    if (text.includes('show-append')) {
      const received = appends.get(sessionId) ?? [];

      await update({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: received.length === 0 ? 'append: none' : `append: ${received.join(' || ')}` },
      });

      return { stopReason: 'end_turn' };
    }

    // What the session's MCP servers listed, as the model would see each tool: `mcp_<server>_<tool>: <description>`.
    if (text.includes('show-tools')) {
      const listed = await Promise.all(
        (mcp.get(sessionId) ?? []).map(async (server) =>
          (await server.tools).map((tool) => `mcp_${server.name}_${tool.name}: ${tool.description}`),
        ),
      );

      await update({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: `tools: ${listed.flat().join(' || ') || 'none'}` },
      });

      return { stopReason: 'end_turn' };
    }

    // `agy`'s own command: the session shrinks to a checkpoint summary.
    if (text.trimStart().startsWith('/compact')) {
      await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Conversation compacted.' } });
      await update({ sessionUpdate: 'usage_update', used: 321, size: 1_048_576 });

      return { stopReason: 'end_turn' };
    }

    await update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking.' } });

    const asked = /ask-question(?::(\{.*\}))?/s.exec(text);

    if (asked) {
      return askQuestion(sessionId, asked[1] ? JSON.parse(asked[1]) : QUESTION_SCHEMA, update, client, text);
    }

    const bridged = /use-opencode:(\S+)(?:\s+(\{.*\}))?/s.exec(text);

    if (bridged) {
      const cancel = new AbortController();

      prompts.set(sessionId, cancel);

      try {
        return await callOpenCode(
          sessionId,
          text,
          String(bridged[1]),
          bridged[2] ? JSON.parse(bridged[2]) : {},
          cancel.signal,
          client,
        );
      } finally {
        prompts.delete(sessionId);
      }
    }

    if (text.includes('permission')) {
      const answer = await client.request('session/request_permission', {
        sessionId,
        toolCall: text.includes('bridged-permission')
          ? {
              toolCallId: 'perm-1',
              title: 'mcp tool',
              name: text.includes('db_query')
                ? 'mcp_opencode_db_query'
                : text.includes('disambiguated')
                  ? 'mcp_opencode_b4823f84_skill'
                  : 'mcp_opencode_skill',
              kind: 'other',
              rawInput: {},
            }
          : { toolCallId: 'perm-1', title: 'Run rm -rf build', kind: 'execute', rawInput: { command: 'rm -rf build' } },
        options: [
          { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
          { optionId: 'no', name: 'Deny', kind: 'reject_once' },
        ],
      });

      // Like agy 1.5.30: a refused command fails its own call with agy's "user denied" text.
      if (
        !text.includes('bridged-permission') &&
        (answer.outcome.outcome !== 'selected' || answer.outcome.optionId !== 'yes')
      ) {
        await update({
          sessionUpdate: 'tool_call',
          toolCallId: 'perm-1',
          title: 'Run rm -rf build',
          kind: 'execute',
          status: 'failed',
          rawOutput: 'user denied permission to run command: rm -rf build',
        });
      }

      await update({
        sessionUpdate: 'agent_message_chunk',
        content: {
          type: 'text',
          text: `permission: ${answer.outcome.outcome === 'selected' ? answer.outcome.optionId : 'cancelled'}. `,
        },
      });
    }

    await update({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-1',
      title: 'List files',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { command: 'ls' },
    });

    await update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'a.txt' } }],
    });

    await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `echo: ${text}` } });
    await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ` (${JSON.stringify(selected)})` } });
    await update({ sessionUpdate: 'usage_update', used: 1234, size: 1_048_576 });

    const info = sessionInfo.get(sessionId);

    if (text.includes('blank-title')) {
      await update({ sessionUpdate: 'session_info_update', title: '   ' });
    } else if (info && !info.title) {
      info.title = `Agy: ${text.slice(0, 20)}`;

      if (text.includes('push-title')) {
        await update({ sessionUpdate: 'session_info_update', title: info.title });
      }
    } else if (info?.title && text.includes('push-title')) {
      await update({ sessionUpdate: 'session_info_update', title: info.title });
    }

    // Like agy 1.5.16: per-turn counts, input without the cache reads, output with the thoughts.
    const usage = {
      inputTokens: 1000,
      outputTokens: 34,
      cachedReadTokens: 200,
      cachedWriteTokens: 0,
      thoughtTokens: 30,
      totalTokens: 1234,
    };

    return { stopReason: 'end_turn', usage };
  })
  .onNotification('session/cancel', ({ params }) => {
    prompts.get(params.sessionId)?.abort();
  })
  .connect(ndJsonStream(output, input));

async function callOpenCode(
  sessionId: string,
  text: string,
  tool: string,
  args: Record<string, unknown>,
  cancelled: AbortSignal,
  client: AcpClient,
): Promise<{ stopReason: 'end_turn' | 'cancelled' }> {
  const update = (value: SessionUpdate) => client.notify('session/update', { sessionId, update: stamped(sessionId, value) });
  const name = text.includes('disambiguated') ? `mcp_opencode_b4823f84_${tool}` : `mcp_opencode_${tool}`;

  const toolCall = {
    toolCallId: 'mcp-call-1',
    title: name,
    name,
    kind: 'other' as const,
    rawInput: { ...args, toolSummary: `Run ${tool}` },
  };

  const say = async (message: string) => {
    await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: message } });
  };

  let servers = (mcp.get(sessionId) ?? []).filter((server) => server.name === 'opencode');

  if (text.includes('manual-mcp')) {
    // Started like a server from `mcp_config.json`: the bridge flag, but none of the plugin's socket, session or token.
    const configured = servers[0];

    servers = configured
      ? [
          startMcp(
            {
              name: 'opencode',
              command: (configured.server as { command: string }).command,
              args: [String((configured.server as { args: string[] }).args[0]), '--antigravity-acp-bridge'],
              env: [],
            },
            process.env,
          ),
        ]
      : [];
    mcp.set(sessionId, [...(mcp.get(sessionId) ?? []), ...servers]);
  }

  const offering = await Promise.all(
    servers.map(async (server) => ((await server.tools).some((listed) => listed.name === tool) ? server : undefined)),
  );

  const server = offering.find((candidate) => candidate !== undefined);

  if (!server) {
    await say(`tool not offered: ${tool}`);

    return { stopReason: 'end_turn' };
  }

  await update({ sessionUpdate: 'tool_call', ...toolCall, status: 'pending' });

  const answer = await client.request('session/request_permission', {
    sessionId,
    toolCall,
    options: [
      { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
      { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
    ],
  });

  if (answer.outcome.outcome !== 'selected' || answer.outcome.optionId !== 'allow') {
    await update({ sessionUpdate: 'tool_call_update', toolCallId: toolCall.toolCallId, status: 'failed' });
    await say('tool denied');

    return { stopReason: 'end_turn' };
  }

  await update({ sessionUpdate: 'tool_call_update', toolCallId: toolCall.toolCallId, status: 'in_progress' });

  if (text.includes('parallel')) {
    const results = await Promise.all([
      callOnce(sessionId, server, tool, args, text, cancelled),
      callOnce(sessionId, server, tool, args, text, cancelled),
    ]);

    await update({ sessionUpdate: 'tool_call_update', toolCallId: toolCall.toolCallId, status: 'completed' });

    for (const result of results) {
      if (result.kind !== 'result') {
        return { stopReason: 'cancelled' };
      }

      await say(`tool ${result.isError ? 'error' : 'result'}: ${result.output}\n`);
    }

    return { stopReason: 'end_turn' };
  }

  const outputs: string[] = [];

  for (let round = 1; round <= (text.includes('twice') ? 2 : 1); round += 1) {
    const outcome = await callOnce(sessionId, server, tool, args, text, cancelled);

    if (outcome.kind !== 'result') {
      await update({ sessionUpdate: 'tool_call_update', toolCallId: toolCall.toolCallId, status: 'failed' });

      // A `session/cancel` from the client right after the cut ends the turn.
      await new Promise((resolve) => setTimeout(resolve, 200));

      if (outcome.kind === 'cancelled' || cancelled.aborted) {
        return { stopReason: 'cancelled' };
      }

      await say(`MCP tool call to server "opencode" timed out`);

      return { stopReason: 'end_turn' };
    }

    outputs.push(outcome.output);

    if (outcome.isError) {
      await update({ sessionUpdate: 'tool_call_update', toolCallId: toolCall.toolCallId, status: 'failed' });
      await say(`tool error: ${outcome.output}`);

      return { stopReason: 'end_turn' };
    }
  }

  const output = outputs.join(' | ');

  await update({
    sessionUpdate: 'tool_call_update',
    toolCallId: toolCall.toolCallId,
    status: 'completed',
    content: [{ type: 'content', content: { type: 'text', text: output } }],
  });
  await say(`tool result: ${output}`);

  return { stopReason: 'end_turn' };
}

async function callOnce(
  sessionId: string,
  server: McpClient,
  tool: string,
  args: Record<string, unknown>,
  text: string,
  cancelled: AbortSignal,
): Promise<{ kind: 'result'; output: string; isError: boolean } | { kind: 'timeout' | 'cancelled' }> {
  const call = server.request('tools/call', {
    name: tool,
    arguments: args,
    _meta: {
      'antigravity.google/conversation_id': sessionId,
      'antigravity.google/root_conversation_id': sessionId,
      'progressToken': 1,
    },
  });

  const timeout = /mcp-timeout:(\d+)/.exec(text);

  const outcome = await new Promise<{ kind: 'result'; message: Record<string, unknown> } | { kind: 'timeout' | 'cancelled' }>(
    (resolve) => {
      void call.answer.then((message) => resolve({ kind: 'result', message }));
      cancelled.addEventListener('abort', () => resolve({ kind: 'cancelled' }), { once: true });

      if (timeout) {
        setTimeout(() => resolve({ kind: 'timeout' }), Number(timeout[1]));
      }
    },
  );

  if (outcome.kind !== 'result') {
    server.notify('notifications/cancelled', {
      requestId: call.id,
      reason: outcome.kind === 'timeout' ? 'context deadline exceeded' : 'context canceled',
    });

    return outcome;
  }

  const result = outcome.message['result'] as { content: Array<{ type: string; text?: string }>; isError?: boolean };

  return {
    kind: 'result',
    output: result.content.map((item) => item.text ?? `[${item.type}]`).join('\n'),
    isError: result.isError === true,
  };
}
