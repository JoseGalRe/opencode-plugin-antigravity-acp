import { createPatch, FILE_HEADERS_ONLY } from 'diff';
import { z } from 'zod';

import { PROVIDER_ID } from '../models/models.types.ts';

import type { StreamPart } from '../ai-sdk/ai-sdk.types.ts';
import type { ToolState } from '../turn/turn.types.ts';
import type { DisplayedCall, ToolDisplay } from './tool-display.types.ts';
import type { ToolCallContent, ToolCallUpdate } from '@agentclientprotocol/sdk';

/**
 * OpenCode 2.6.7's built-in read and edit rows hide provider output. Namespaced calls stay expandable.
 */
const EDIT_NAME = `${PROVIDER_ID}.edit`;
const READ_NAME = `${PROVIDER_ID}.read`;
const SKILL_NAME = `${PROVIDER_ID}.skill`;

const SKILL_FILE = /(?:^|[\\/])skills[\\/]([^\\/]+)[\\/]SKILL\.md$/i;

const COMMAND = z.looseObject({
  CommandLine: z.string().min(1),
  toolSummary: z.string().optional(),
});

const COMMAND_RESULT = z.object({
  exit_code: z.int(),
  output: z.string(),
});

const READ = z.looseObject({
  Path: z.string().min(1),
  StartLine: z.int().positive().optional(),
  EndLine: z.int().positive().optional(),
});

const WRITE = z.looseObject({
  Path: z.string().min(1),
  Content: z.string(),
});

const CHANGE = z
  .object({
    Target: z.string(),
    Replacement: z.string(),
  })
  .transform(({ Target, Replacement }) => ({ oldString: Target, newString: Replacement }));

const EDIT = z.object({
  Path: z.string().min(1),
  Edits: z.array(CHANGE).min(1).optional(),
});

const STEPS = z.object({
  steps: z.array(
    z.object({
      title: z.string().min(1),
      status: z.enum(['pending', 'in_progress', 'done']),
    }),
  ),
});

/**
 * Translates only known `agy` calls with matching arguments. The bridge and permission checks use the original call.
 *
 * @param update The first ACP event for this tool ID.
 *
 * @returns The provider-executed call and whether it uses a recognized mapping.
 */
export function displayCall(update: ToolCallUpdate): DisplayedCall {
  const mapped = mappedInput(update);

  const { name, input } = mapped ?? originalInput(update);

  return {
    mapped: mapped !== undefined,
    call: {
      type: 'tool-call',
      toolCallId: update.toolCallId,
      toolName: name,
      input: JSON.stringify(input),
      providerExecuted: true,
      dynamic: true,
    },
  };
}

function mappedInput(call: ToolCallUpdate): ToolDisplay | undefined {
  const { rawInput } = call;

  switch (call.name) {
    case 'run_command': {
      const parsed = COMMAND.safeParse(rawInput);

      if (!parsed.success) break;

      const { CommandLine, toolSummary, ...options } = parsed.data;

      return { name: 'shell', input: { ...options, command: CommandLine, description: toolSummary || call.title } };
    }

    case 'read_file': {
      const parsed = READ.safeParse(rawInput);

      if (!parsed.success) break;

      const { Path, StartLine, EndLine, ...options } = parsed.data;

      if (StartLine === undefined && EndLine === undefined && options['ByteOffset'] === undefined) {
        const skill = skillName(Path);

        if (skill !== undefined) {
          return { name: SKILL_NAME, input: { ...options, id: skill, name: skill, path: Path } };
        }
      }

      const start = StartLine ?? 1;

      if (EndLine !== undefined && EndLine < start) break;

      const limit = EndLine === undefined ? undefined : EndLine - start + 1;

      return { name: READ_NAME, input: { ...options, path: Path, offset: StartLine, limit } };
    }

    case 'write_file': {
      const parsed = WRITE.safeParse(rawInput);

      if (!parsed.success) break;

      const { Path, Content, ...options } = parsed.data;

      return { name: 'write', input: { ...options, path: Path, content: Content } };
    }

    case 'edit_file': {
      const parsed = EDIT.safeParse(rawInput);

      if (!parsed.success) break;

      const { Path, Edits } = parsed.data;

      const change = Edits ? { edits: Edits } : CHANGE.safeParse(rawInput).data;

      if (change) return { name: EDIT_NAME, input: { path: Path, ...change } };

      break;
    }

    case 'update_steps': {
      const parsed = STEPS.safeParse(rawInput);

      if (!parsed.success) break;

      const todos = parsed.data.steps.map(({ title, status }) => ({
        content: title,
        status: status === 'done' ? 'completed' : status,
      }));

      return { name: 'todowrite', input: { todos } };
    }
  }

  return undefined;
}

function skillName(path: string): string | undefined {
  if (path.includes('://')) return undefined;

  return SKILL_FILE.exec(path)?.[1]?.trim() || undefined;
}

function originalInput(call: ToolCallUpdate): ToolDisplay {
  const { rawInput } = call;

  const name = call.name ?? call.kind ?? 'tool';
  const title = call.title ?? name;

  const input: Record<string, unknown> = {
    title,
    ...(rawInput !== null && typeof rawInput === 'object' && !Array.isArray(rawInput) ? rawInput : { input: rawInput }),
  };

  if (!('path' in input || 'description' in input)) {
    if (typeof input['Path'] === 'string') input['path'] = input['Path'];
    else if (call.title) input['description'] = call.title;
  }

  return { name, input };
}

/**
 * Builds the final provider result. OpenCode serializes an untyped object as JSON, even for built-in tools.
 *
 * @param tool The original presentation and the latest ACP result fields for this ID.
 * @param status The terminal ACP status or the translator's settlement of a pending call.
 * @param refusal OpenCode's reason for refusing a failed call, when available.
 *
 * @returns One result paired with the original streamed call.
 */
export function displayResult(tool: ToolState, status: 'completed' | 'failed', refusal?: string): StreamPart {
  const isError = status === 'failed';
  const command = tool.mapped && tool.name === 'shell' ? COMMAND_RESULT.safeParse(tool.rawOutput).data : undefined;

  const output = command
    ? shellOutput(command.output, command.exit_code)
    : outputOf(tool, tool.mapped && tool.name === EDIT_NAME);

  const value =
    isError && refusal !== undefined ? `OpenCode refused this call: ${refusal}${output ? `\n\n${output}` : ''}` : output;

  return {
    type: 'tool-result',
    toolCallId: tool.toolCallId,
    toolName: tool.name,
    result: tool.mapped ? { type: isError ? 'error' : 'text', value } : { output: value },
    ...(command && { providerMetadata: { [PROVIDER_ID]: { exit: command.exit_code } } }),
    isError,
    dynamic: true,
  };
}

function shellOutput(output: string, exit: number): string {
  const header = `Command exited with code ${exit}.`;
  const prefix = `${header}\n\n`;

  if (!output.startsWith(prefix)) {
    return exit === 0 || output.includes(header) ? output : `${header}\n\n${output}`;
  }

  const body = output.slice(prefix.length);
  const text = body === 'No output from the command.' ? '' : body.replace(/^Command output:\n/, '');

  return exit === 0 ? text : header + (text ? `\n\n${text}` : '');
}

function outputOf(call: ToolState, showChanges: boolean): string {
  const output = (call.content ?? []).map((item) => describeContent(item, showChanges)).filter(Boolean);

  if (output.length > 0) {
    return output.join('\n\n');
  }

  if (typeof call.rawOutput === 'string') {
    return call.rawOutput;
  }

  return call.rawOutput === undefined ? '' : JSON.stringify(call.rawOutput);
}

function describeContent(content: ToolCallContent, showChanges: boolean): string {
  switch (content.type) {
    case 'content': {
      return content.content.type === 'text' ? content.content.text : `[${content.content.type}]`;
    }

    case 'diff': {
      const { oldText, newText, path } = content;

      const summary = `${oldText == null ? 'Created' : 'Edited'} ${path}`;

      if (!showChanges || oldText == null || oldText === newText || oldText.length + newText.length > 256_000) {
        return summary;
      }

      // Bound the comparison and keep unchanged file contents out of the transcript.
      return (
        createPatch(path, oldText, newText, undefined, undefined, {
          context: 0,
          maxEditLength: 512,
          headerOptions: FILE_HEADERS_ONLY,
        }) ?? summary
      );
    }

    case 'terminal': {
      return `[terminal ${content.terminalId}]`;
    }

    default: {
      // A subagent session reference: nothing to show in the result.
      return '';
    }
  }
}
