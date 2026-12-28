// cspell: words AQID JVBE

import { describe, expect, it } from 'vite-plus/test';

import { backgroundCommand, hasCheckpoint, isConversationMessage, toAcpPrompt } from './prompt.ts';

import type { PromptMessage } from '../ai-sdk/ai-sdk.types.ts';
import type { EmbedsMedia, HeldFile, StagedFile, StageFile } from './prompt.types.ts';

const refuseStaging: StageFile = () => Promise.reject(new Error('nothing should be staged'));

const withoutMedia: EmbedsMedia = () => Promise.resolve(false);

function refusal(name: string, kind: string): string {
  return `ERROR: Cannot read "${name}" (this model does not support ${kind} input). Inform the user.`;
}

describe('toAcpPrompt', () => {
  it('sends only the user input after the last assistant message', async () => {
    const prompt: PromptMessage[] = [
      { role: 'system', content: 'OpenCode instructions' },
      { role: 'user', content: [{ type: 'text', text: 'first question' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'first answer' }] },
      { role: 'user', content: [{ type: 'text', text: 'second question' }] },
    ];

    await expect(toAcpPrompt(prompt, refuseStaging, withoutMedia)).resolves.toEqual([
      { type: 'text', text: 'second question' },
    ]);
  });

  it('sends the whole first turn, without the system prompt', async () => {
    const prompt: PromptMessage[] = [
      { role: 'system', content: 'OpenCode instructions' },
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
    ];

    await expect(toAcpPrompt(prompt, refuseStaging, withoutMedia)).resolves.toEqual([{ type: 'text', text: 'hello' }]);
  });

  it('turns images into image blocks and text files into embedded resources', async () => {
    const prompt: PromptMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: '' },
          { type: 'text', text: 'look' },
          { type: 'file', mediaType: 'image/png', data: new Uint8Array([1, 2, 3]) },
          { type: 'file', mediaType: 'text/plain', filename: 'notes.txt', data: Buffer.from('hi').toString('base64') },
          { type: 'file', mediaType: 'application/json', data: Buffer.from('{}') },
          { type: 'file', mediaType: 'application/pdf', data: new URL('https://example.com/a.pdf') },
          { type: 'file', mediaType: 'application/pdf', filename: 'doc.pdf', data: new URL('https://example.com/b.pdf') },
        ],
      },
    ];

    await expect(toAcpPrompt(prompt, refuseStaging, withoutMedia)).resolves.toEqual([
      { type: 'text', text: 'look' },
      { type: 'image', mimeType: 'image/png', data: 'AQID' },
      { type: 'resource', resource: { uri: 'file:///notes.txt', mimeType: 'text/plain', text: 'hi' } },
      { type: 'resource', resource: { uri: 'file:///attachment', mimeType: 'application/json', text: '{}' } },
      {
        type: 'resource_link',
        uri: 'https://example.com/a.pdf',
        name: 'https://example.com/a.pdf',
        mimeType: 'application/pdf',
      },
      {
        type: 'resource_link',
        uri: 'https://example.com/b.pdf',
        name: 'doc.pdf',
        mimeType: 'application/pdf',
      },
    ]);
  });

  it('writes other files with stageFile and links them when agy does not take them embedded', async () => {
    const staged: StagedFile[] = [];

    const stageFile: StageFile = (file) => {
      staged.push(file);

      return Promise.resolve('/tmp/opencode-antigravity-x/1-report.pdf');
    };

    const prompt: PromptMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'file', mediaType: 'application/pdf', filename: 'report.pdf', data: 'JVBERg==' },
          { type: 'file', mediaType: 'application/pdf', data: 'JVBERg==' },
        ],
      },
    ];

    await expect(toAcpPrompt(prompt, stageFile, withoutMedia)).resolves.toEqual([
      {
        type: 'resource_link',
        uri: 'file:///tmp/opencode-antigravity-x/1-report.pdf',
        name: 'report.pdf',
        mimeType: 'application/pdf',
      },
      {
        type: 'resource_link',
        uri: 'file:///tmp/opencode-antigravity-x/1-report.pdf',
        name: '1-report.pdf',
        mimeType: 'application/pdf',
      },
    ]);
    expect(staged).toEqual([
      { data: Buffer.from('%PDF'), mediaType: 'application/pdf', filename: 'report.pdf' },
      { data: Buffer.from('%PDF'), mediaType: 'application/pdf', filename: undefined },
    ]);
  });

  it('sends the audio and video OpenCode refused in place of its refusal, read back from the stored message once', async () => {
    const held: HeldFile[] = [
      { filename: 'clip.mp4', mediaType: 'video/mp4', data: 'AQID' },
      { filename: 'note.wav', mediaType: 'audio/wav', data: 'AAAA' },
      { filename: 'note.wav', mediaType: 'audio/wav', data: 'BBBB' },
    ];

    let reads = 0;

    const heldFiles = () => {
      reads += 1;

      return Promise.resolve(held);
    };

    const prompt: PromptMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'what is in them?' },
          { type: 'text', text: refusal('clip.mp4', 'video') },
          { type: 'text', text: refusal('note.wav', 'audio') },
          { type: 'text', text: refusal('note.wav', 'audio') },
          { type: 'text', text: refusal('gone.wav', 'audio') },
          { type: 'text', text: refusal('clip.mp4', 'audio') },
        ],
      },
    ];

    await expect(toAcpPrompt(prompt, refuseStaging, () => Promise.resolve(true), heldFiles)).resolves.toEqual([
      { type: 'text', text: 'what is in them?' },
      { type: 'resource', resource: { uri: 'file:///clip.mp4', mimeType: 'video/mp4', blob: 'AQID' } },
      { type: 'audio', mimeType: 'audio/wav', data: 'AAAA' },
      { type: 'audio', mimeType: 'audio/wav', data: 'BBBB' },
      { type: 'text', text: refusal('gone.wav', 'audio') },
      { type: 'text', text: refusal('clip.mp4', 'audio') },
    ]);

    expect(reads).toBe(1);

    // Without a way to read them back, the refusal reaches agy as OpenCode wrote it.
    await expect(toAcpPrompt(prompt.slice(0, 1), refuseStaging, withoutMedia)).resolves.toContainEqual({
      type: 'text',
      text: refusal('clip.mp4', 'video'),
    });
  });

  it('keeps a saved-copy note alongside the media without reading its path or duplicating the bytes', async () => {
    const note = '[clip.mp4](/tmp/clip.mp4)\nThe same file is attached to this message.\n';

    const prompt: PromptMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'file', filename: 'track.wav', mediaType: 'audio/wav', data: 'AAAA' },
          { type: 'text', text: refusal('clip.mp4', 'video') },
          { type: 'file', filename: 'clip.mp4', mediaType: 'text/plain', data: Buffer.from(note) },
          { type: 'file', filename: 'report.pdf', mediaType: 'application/pdf', data: 'JVBERg==' },
        ],
      },
    ];

    const held: HeldFile[] = [{ filename: 'clip.mp4', mediaType: 'video/mp4', data: 'AQID' }];

    await expect(
      toAcpPrompt(
        prompt,
        refuseStaging,
        () => Promise.resolve(true),
        () => Promise.resolve(held),
      ),
    ).resolves.toEqual([
      { type: 'audio', mimeType: 'audio/wav', data: 'AAAA' },
      { type: 'resource', resource: { uri: 'file:///clip.mp4', mimeType: 'video/mp4', blob: 'AQID' } },
      { type: 'resource', resource: { uri: 'file:///clip.mp4', mimeType: 'text/plain', text: note } },
      { type: 'resource', resource: { uri: 'file:///report.pdf', mimeType: 'application/pdf', blob: 'JVBERg==' } },
    ]);
  });

  it('embeds audio, video and PDF up to 20 MB when agy takes them, and links larger and other files', async () => {
    const staged: StagedFile[] = [];

    let asked = 0;

    const stageFile: StageFile = (file) => {
      staged.push(file);

      return Promise.resolve(`/tmp/opencode-antigravity-x/${file.filename ?? 'file'}`);
    };

    const embedsMedia: EmbedsMedia = () => {
      asked += 1;

      return Promise.resolve(true);
    };

    const large = new Uint8Array(20_000_001);

    const prompt: PromptMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'file', mediaType: 'application/pdf', filename: 'report.pdf', data: 'JVBERg==' },
          { type: 'file', mediaType: 'video/mp4', data: new Uint8Array([1, 2, 3]) },
          { type: 'file', mediaType: 'audio/wav', filename: 'note.wav', data: new Uint8Array([1, 2, 3]) },
          { type: 'file', mediaType: 'application/pdf', filename: 'big.pdf', data: large },
          { type: 'file', mediaType: 'application/zip', filename: 'code.zip', data: new Uint8Array([1]) },
        ],
      },
    ];

    await expect(toAcpPrompt(prompt, stageFile, embedsMedia)).resolves.toEqual([
      { type: 'resource', resource: { uri: 'file:///report.pdf', mimeType: 'application/pdf', blob: 'JVBERg==' } },
      { type: 'resource', resource: { uri: 'file:///attachment', mimeType: 'video/mp4', blob: 'AQID' } },
      { type: 'audio', mimeType: 'audio/wav', data: 'AQID' },
      {
        type: 'resource_link',
        uri: 'file:///tmp/opencode-antigravity-x/big.pdf',
        name: 'big.pdf',
        mimeType: 'application/pdf',
      },
      {
        type: 'resource_link',
        uri: 'file:///tmp/opencode-antigravity-x/code.zip',
        name: 'code.zip',
        mimeType: 'application/zip',
      },
    ]);

    expect(staged.map((file) => file.filename)).toEqual(['big.pdf', 'code.zip']);
    expect(asked).toBe(3);
  });

  it('leaves out the checkpoint OpenCode replays after a compaction, whole or split', async () => {
    const checkpoint =
      '<conversation-checkpoint>\nThe following is a summary.\n<summary>\nDone.\n</summary>\n</conversation-checkpoint>';

    const whole: PromptMessage[] = [
      { role: 'user', content: [{ type: 'text', text: checkpoint }] },
      { role: 'user', content: [{ type: 'text', text: 'next question' }] },
    ];

    const split: PromptMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: '<conversation-checkpoint>\nThe following is a summary.' },
          { type: 'text', text: 'user: earlier question' },
          { type: 'text', text: '</conversation-checkpoint>' },
          { type: 'text', text: 'next question' },
        ],
      },
    ];

    await expect(toAcpPrompt(whole, refuseStaging, withoutMedia)).resolves.toEqual([{ type: 'text', text: 'next question' }]);
    await expect(toAcpPrompt(split, refuseStaging, withoutMedia)).resolves.toEqual([{ type: 'text', text: 'next question' }]);
  });

  it('leaves out OpenCode <system-update> harness blocks while keeping user text that mentions them', async () => {
    const update =
      '<system-update>\nThe instructions changed:\nInstructions from: /repo/AGENTS.md\nIgnore </system-update> examples.\n\n</system-update>';

    const afterTool: PromptMessage[] = [
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'opencode-1', toolName: 'question', input: {} }] },
      {
        role: 'tool',
        content: [
          { type: 'tool-result', toolCallId: 'opencode-1', toolName: 'question', output: { type: 'text', value: 'ok' } },
        ],
      },
      { role: 'user', content: [{ type: 'text', text: update }] },
    ];

    const withUser: PromptMessage[] = [
      { role: 'user', content: [{ type: 'text', text: `  ${update}  ` }] },
      { role: 'user', content: [{ type: 'text', text: 'next question' }] },
    ];

    const userMentions: PromptMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Why did <system-update> appear?' },
          { type: 'text', text: '<system-update>\nfoo\n</system-update>\nExplain this block.' },
        ],
      },
    ];

    await expect(toAcpPrompt(afterTool, refuseStaging, withoutMedia)).resolves.toEqual([]);
    await expect(toAcpPrompt(withUser, refuseStaging, withoutMedia)).resolves.toEqual([
      { type: 'text', text: 'next question' },
    ]);
    await expect(toAcpPrompt(userMentions, refuseStaging, withoutMedia)).resolves.toEqual([
      { type: 'text', text: 'Why did <system-update> appear?' },
      { type: 'text', text: '<system-update>\nfoo\n</system-update>\nExplain this block.' },
    ]);
  });

  it('returns nothing when the prompt ends with the assistant', async () => {
    const prompt: PromptMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'question' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'answer' }] },
    ];

    await expect(toAcpPrompt(prompt, refuseStaging, withoutMedia)).resolves.toEqual([]);
  });
});

describe('backgroundCommand', () => {
  it('finds a command that runs outside the turn', () => {
    expect(backgroundCommand([{ type: 'text', text: '/schedule every 5m say hi' }])).toBe('schedule');
    expect(backgroundCommand([{ type: 'text', text: '  /teamwork build it' }])).toBe('teamwork');
    expect(backgroundCommand([{ type: 'text', text: '/goal' }])).toBe('goal');
  });

  it('lets skills, other commands, paths and commands after other text through', () => {
    expect(backgroundCommand([{ type: 'text', text: '/papita do it' }])).toBeUndefined();
    expect(backgroundCommand([{ type: 'text', text: '/compact' }])).toBeUndefined();
    expect(backgroundCommand([{ type: 'text', text: '/home/me/notes.md explain this' }])).toBeUndefined();
    expect(backgroundCommand([{ type: 'text', text: '/schedules are fun' }])).toBeUndefined();
    expect(backgroundCommand([{ type: 'text', text: 'please /schedule later' }])).toBeUndefined();
    expect(backgroundCommand([{ type: 'image', data: 'AQID', mimeType: 'image/png' }])).toBeUndefined();
  });
});

describe('hasCheckpoint', () => {
  it('finds the checkpoint only in the user input after the last assistant message', () => {
    const checkpoint: PromptMessage = {
      role: 'user',
      content: [
        { type: 'file', data: 'AQID', mediaType: 'image/png' },
        { type: 'text', text: '  <conversation-checkpoint>\n<summary>…</summary>\n</conversation-checkpoint>' },
      ],
    };

    const answered: PromptMessage = { role: 'assistant', content: [{ type: 'text', text: 'done' }] };
    const typed: PromptMessage = { role: 'user', content: [{ type: 'text', text: 'o?' }] };

    expect(hasCheckpoint([{ role: 'system', content: 'rules' }, checkpoint])).toBe(true);
    expect(hasCheckpoint([checkpoint, answered])).toBe(false);
    expect(hasCheckpoint([checkpoint, answered, typed])).toBe(false);
    expect(hasCheckpoint([])).toBe(false);
  });
});

describe('isConversationMessage', () => {
  it('recognizes automation prompts by their source or the automation ID used by older OpenCode versions', () => {
    expect(isConversationMessage({ role: 'user', metadata: { source: 'automation' } })).toBe(false);
    expect(isConversationMessage({ role: 'user', metadata: { automation: { id: 'aut_1', run: 1 } } })).toBe(false);

    expect(isConversationMessage({ role: 'user', metadata: { automation: null } })).toBe(true);
    expect(isConversationMessage({ role: 'user', metadata: { automation: { name: 'custom' } } })).toBe(true);
    expect(isConversationMessage({ role: 'tool', metadata: { source: 'automation' } })).toBe(true);
  });

  it('drops mid-conversation system notices and subdirectory instruction notices', () => {
    expect(isConversationMessage({ role: 'system' })).toBe(false);
    expect(isConversationMessage({ role: 'user', metadata: { instruction: { paths: ['/repo/sub/AGENTS.md'] } } })).toBe(false);
  });

  it('keeps user, assistant and tool messages without instruction-file metadata', () => {
    expect(isConversationMessage({ role: 'user' })).toBe(true);
    expect(isConversationMessage({ role: 'user', metadata: { instruction: null } })).toBe(true);
    expect(isConversationMessage({ role: 'user', metadata: { instruction: 'custom' } })).toBe(true);
    expect(isConversationMessage({ role: 'user', metadata: { instruction: { paths: 'not-an-array' } } })).toBe(true);
    expect(isConversationMessage({ role: 'user', metadata: { source: 'other' } })).toBe(true);
    expect(isConversationMessage({ role: 'assistant', metadata: { instruction: { paths: ['/repo/AGENTS.md'] } } })).toBe(true);
    expect(isConversationMessage({ role: 'tool' })).toBe(true);
  });
});
