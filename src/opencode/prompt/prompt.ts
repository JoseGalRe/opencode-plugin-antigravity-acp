import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { PromptMessage } from '../ai-sdk/ai-sdk.types.ts';
import type { ContextMessage, EmbedsMedia, FilePart, HeldFile, HeldFiles, StageFile } from './prompt.types.ts';
import type { ContentBlock } from '@agentclientprotocol/sdk';

/**
 * The tags around the summary OpenCode replays after a compaction (OpenCode 2.4.1).
 */
const CHECKPOINT = {
  OPEN: '<conversation-checkpoint>',
  CLOSE: '</conversation-checkpoint>',
};

/**
 * The tags OpenCode's AI SDK adapter wraps mid-conversation `system` messages in when passing them as `user` messages
 * to `doStream` (OpenCode 2.6.7): harness updates (edited `AGENTS.md`, date changes, catalog or skill updates), not
 * user input.
 */
const SYSTEM_UPDATE = {
  OPEN: '<system-update>',
  CLOSE: '</system-update>',
};

/**
 * Commands of `agy`, built in or skills it ships, that start work outside the user's turn: a schedule, a goal it runs
 * until done, teams of agents, background hand-offs. Every other command, the user's own skills included, runs within
 * the turn and passes.
 */
const BACKGROUND_COMMANDS: ReadonlySet<string> = new Set([
  'boost',
  'chief-of-staff',
  'claude-handoff',
  'goal',
  'schedule',
  'swarm',
  'teamwork',
]);

/**
 * A leading slash command: `/` and a name, then whitespace or the end.
 */
const COMMAND_PATTERN = /^\/([A-Za-z][\w-]*)(?=\s|$)/;

/**
 * The largest file sent embedded, in bytes: `agy` refuses a larger one before the turn starts (`media exceeds 20MB
 * limit`, agy 1.5.27), so it goes as a link instead.
 */
const MEDIA_LIMIT = 20_000_000;

/**
 * The text OpenCode 2.5.0 puts in place of an audio or video file for a model on an API other than Gemini's own,
 * whatever the model declares: the file's name and its kind.
 */
const MEDIA_REFUSAL = /^ERROR: Cannot read "(.+)" \(this model does not support (audio|video) input\)\. Inform the user\.$/;

const NO_HELD_FILES: HeldFiles = () => Promise.resolve([]);

/**
 * Converts the new user input of an OpenCode prompt into ACP content blocks. `agy` keeps the conversation itself,
 * so only the user messages after the last assistant message are sent: earlier turns, OpenCode's system prompt and
 * its tool definitions are not. Neither are the `<conversation-checkpoint>` OpenCode replays after a compaction nor
 * the `<system-update>` blocks its AI SDK adapter emits for mid-conversation harness updates: the compacted context
 * lives in `agy`'s session and OpenCode's system prompt stays local.
 *
 * Text and images are sent in the prompt, and so are audio, video and PDF files up to 20 MB when `agy` takes them
 * (agy 1.5.27), which its model then reads itself. Any other file is written with `stageFile` and sent as a
 * `resource_link`, which `agy` reads with its own tools: older versions ignore such files embedded (agy 1.5.16).
 *
 * OpenCode does not hand audio or video to an `antigravity` model and sends its refusal in their place. The refused
 * file is taken from the user's message as OpenCode stored it (`heldFiles`) and sent like any other in place of the
 * refusal: `agy` keeps the conversation, so the file goes only with this turn and never into OpenCode's history. A
 * refusal whose file is not found stays as text.
 *
 * @param prompt The prompt of one model call, as OpenCode sends it to `doStream`.
 * @param stageFile Writes a file that has to be sent as a link.
 * @param embedsMedia Says whether `agy` takes audio, video and PDF files embedded.
 * @param heldFiles Reads the audio and video files OpenCode stored with the user's message; none when omitted.
 *
 * @returns The blocks for `session/prompt`, empty when the prompt ends without new user input.
 */
export async function toAcpPrompt(
  prompt: readonly PromptMessage[],
  stageFile: StageFile,
  embedsMedia: EmbedsMedia,
  heldFiles: HeldFiles = NO_HELD_FILES,
): Promise<ContentBlock[]> {
  const blocks: ContentBlock[] = [];
  const used = new Set<HeldFile>();

  let held: Promise<readonly HeldFile[]> | undefined;

  async function refusedFile(text: string): Promise<HeldFile | undefined> {
    const refused = MEDIA_REFUSAL.exec(text.trim());

    if (!refused) {
      return undefined;
    }

    held ??= heldFiles();

    // Two attachments may share a name: each refusal takes the next one of its name and kind.
    const file = (await held).find((candidate) => {
      return !used.has(candidate) && candidate.filename === refused[1] && candidate.mediaType.split('/', 1)[0] === refused[2];
    });

    if (file) {
      used.add(file);
    }

    return file;
  }

  let start = prompt.length;

  while (start > 0 && prompt[start - 1]?.role !== 'assistant') {
    start -= 1;
  }

  let inCheckpoint = false;

  for (const message of prompt.slice(start)) {
    if (message.role !== 'user') {
      continue;
    }

    for (const part of message.content) {
      // OpenCode's checkpoint can span several text parts: skip from its opening tag through its closing one.
      if (part.type === 'text' && (inCheckpoint || part.text.trimStart().startsWith(CHECKPOINT.OPEN))) {
        inCheckpoint = !part.text.trimEnd().endsWith(CHECKPOINT.CLOSE);

        continue;
      }

      if (part.type === 'text' && isSystemUpdate(part.text)) {
        continue;
      }

      if (part.type === 'text') {
        const file = await refusedFile(part.text);

        if (file) {
          blocks.push(await fileBlock({ type: 'file', ...file }, stageFile, embedsMedia));
        } else if (part.text.length > 0) {
          blocks.push({ type: 'text', text: part.text });
        }
      } else {
        blocks.push(await fileBlock(part, stageFile, embedsMedia));
      }
    }
  }

  return blocks;
}

/**
 * The background command a prompt starts with, if any. `agy` runs a prompt whose text starts with one of its commands
 * as that command; the ones in `BACKGROUND_COMMANDS` run outside the user's turn. Skills and other commands, and paths
 * such as `/home/me/notes.md`, are not reported.
 *
 * @param blocks The prompt's blocks, as `toAcpPrompt` returns them.
 *
 * @returns The command name without its `/`, or `undefined` when the prompt does not start with a background one.
 */
export function backgroundCommand(blocks: readonly ContentBlock[]): string | undefined {
  const first = blocks[0];
  const name = first?.type === 'text' ? COMMAND_PATTERN.exec(first.text.trimStart())?.[1] : undefined;

  return name !== undefined && BACKGROUND_COMMANDS.has(name) ? name : undefined;
}

/**
 * Whether the prompt's new user input holds OpenCode's `<conversation-checkpoint>`: the model call right after a
 * compaction, whose own input may have been folded into that checkpoint.
 *
 * @param prompt The prompt of one model call, as OpenCode sends it to `doStream`.
 *
 * @returns `true` when a user message after the last assistant message has a text part opening the checkpoint.
 */
export function hasCheckpoint(prompt: readonly PromptMessage[]): boolean {
  const start = prompt.findLastIndex((message) => message.role === 'assistant') + 1;

  return prompt.slice(start).some((message) => {
    return (
      message.role === 'user' &&
      message.content.some((part) => part.type === 'text' && part.text.trimStart().startsWith(CHECKPOINT.OPEN))
    );
  });
}

/**
 * Excludes OpenCode's system updates, instruction-file notices and automation prompts before the AI SDK strips
 * their metadata. An automation can target a child session and arrive as an ordinary primary request.
 *
 * @param message A message from the `context` hook or an input being recovered after automatic compaction.
 *
 * @returns Whether to keep the message in the conversation sent to the provider.
 */
export function isConversationMessage(message: ContextMessage): boolean {
  if (message.role !== 'user') {
    return message.role !== 'system';
  }

  const { automation, instruction, source } = message.metadata ?? {};

  // OpenCode 2.5.1 and pause notices in 2.6.7 carry an automation ID without a source.
  if (
    source === 'automation' ||
    (typeof automation === 'object' && automation !== null && typeof Reflect.get(automation, 'id') === 'string')
  ) {
    return false;
  }

  return !(typeof instruction === 'object' && instruction !== null && Array.isArray(Reflect.get(instruction, 'paths')));
}

function isSystemUpdate(text: string): boolean {
  const trimmed = text.trim();

  return trimmed.startsWith(SYSTEM_UPDATE.OPEN) && trimmed.endsWith(SYSTEM_UPDATE.CLOSE);
}

function isMedia(mediaType: string): boolean {
  return mediaType.startsWith('audio/') || mediaType.startsWith('video/') || mediaType === 'application/pdf';
}

async function fileBlock(part: FilePart, stageFile: StageFile, embedsMedia: EmbedsMedia): Promise<ContentBlock> {
  const { data, mediaType, filename } = part;

  if (data instanceof URL) {
    return { type: 'resource_link', uri: data.href, name: filename ?? data.href, mimeType: mediaType };
  }

  const bytes = typeof data === 'string' ? Buffer.from(data, 'base64') : data;

  if (mediaType.startsWith('image/')) {
    return { type: 'image', data: Buffer.from(bytes).toString('base64'), mimeType: mediaType };
  }

  if (mediaType.startsWith('text/') || mediaType === 'application/json') {
    return {
      type: 'resource',
      resource: {
        uri: `file:///${encodeURIComponent(filename ?? 'attachment')}`,
        mimeType: mediaType,
        text: Buffer.from(bytes).toString('utf8'),
      },
    };
  }

  if (isMedia(mediaType) && bytes.byteLength <= MEDIA_LIMIT && (await embedsMedia())) {
    const base64 = Buffer.from(bytes).toString('base64');

    if (mediaType.startsWith('audio/')) {
      return { type: 'audio', data: base64, mimeType: mediaType };
    }

    return {
      type: 'resource',
      resource: {
        uri: `file:///${encodeURIComponent(filename ?? 'attachment')}`,
        mimeType: mediaType,
        blob: base64,
      },
    };
  }

  const path = await stageFile({ data: bytes, mediaType, filename });

  return { type: 'resource_link', uri: pathToFileURL(path).href, name: filename ?? basename(path), mimeType: mediaType };
}
