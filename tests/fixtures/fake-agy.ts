// A stand-in for `agy acp`: an ACP server on stdio shaped like agy 1.5.16. `session/new` offers Gemini, Claude
// and GPT-OSS models and the thinking levels; each turn thinks, runs one tool and answers with the prompt's text.
// A prompt containing "permission" asks for permission first and reports the outcome; a leading `/compact` compacts.
// Right after `session/new` it announces its slash commands, as agy does. It reports the arguments it
// was started with in `initialize`, and the options set on a session in its answer.
import { Readable, Writable } from 'node:stream';

import { agent, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk';

import type { SessionUpdate } from '@agentclientprotocol/sdk';

const input = Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>;
const output = Writable.toWeb(process.stdout) as WritableStream<Uint8Array>;
const options = new Map<string, Map<string, string>>();
const sessionInfo = new Map<string, { cwd: string; title?: string }>();

let sessions = 0;

process.stderr.write(`fake-agy started with: ${process.argv.slice(2).join(' ')}\n`);

function configOptions() {
  return [
    {
      id: 'model',
      name: 'Model',
      type: 'select' as const,
      currentValue: 'gemini-4-neon',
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
      currentValue: 'high',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' },
      ],
    },
  ];
}

agent()
  .onRequest('initialize', () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentInfo: { name: 'Fake ACP Server', version: '0.0.0' },
    _meta: { args: process.argv.slice(2), cwd: process.cwd() },
  }))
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

    return {
      sessionId,
      _meta: { cwd: params.cwd },
      configOptions: configOptions(),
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
      configOptions: configOptions(),
    };
  })
  .onRequest('session/close', ({ params }) => {
    options.delete(params.sessionId);
    sessionInfo.delete(params.sessionId);
  })
  .onRequest('session/set_config_option', ({ params }) => {
    if ('value' in params && typeof params.value === 'string') {
      options.get(params.sessionId)?.set(params.configId, params.value);
    }

    return { configOptions: [] };
  })
  .onRequest('session/prompt', async ({ params, client }) => {
    const { sessionId } = params;
    const text = params.prompt.map((block) => (block.type === 'text' ? block.text : `[${block.type}]`)).join(' ');
    const selected = Object.fromEntries(options.get(sessionId) ?? []);

    const update = (value: SessionUpdate) => client.notify('session/update', { sessionId, update: value });

    // `agy`'s own command: the session shrinks to a checkpoint summary.
    if (text.trimStart().startsWith('/compact')) {
      await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Conversation compacted.' } });
      await update({ sessionUpdate: 'usage_update', used: 321, size: 1_048_576 });

      return { stopReason: 'end_turn' };
    }

    await update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking.' } });

    if (text.includes('permission')) {
      const answer = await client.request('session/request_permission', {
        sessionId,
        toolCall: { toolCallId: 'perm-1', title: 'Run rm -rf build', kind: 'execute', rawInput: { command: 'rm -rf build' } },
        options: [
          { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
          { optionId: 'no', name: 'Deny', kind: 'reject_once' },
        ],
      });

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
  .connect(ndJsonStream(output, input));
