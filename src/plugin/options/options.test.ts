import { describe, expect, it } from 'vite-plus/test';

import { CATALOG_LIMIT } from '../../opencode/tools/tools.types.ts';

import { readOptions } from './options.ts';
import { DEFAULT_IDLE_TIMEOUT } from './options.types.ts';

describe('readOptions', () => {
  it('runs agy from PATH with no extra flags, the default idle timeout and the tools bridge', () => {
    expect(readOptions({})).toEqual({
      command: 'agy',
      args: [],
      autoRetry: false,
      allowSubagents: false,
      idleTimeout: DEFAULT_IDLE_TIMEOUT,
      tools: true,
      toolsPrompt: true,
      catalogLimit: CATALOG_LIMIT,
      excludeTools: [],
      models: 'gemini',
    });
  });

  it('rejects a string instead of a boolean for subagent access', () => {
    expect(() => readOptions({ allowSubagents: 'false' })).toThrow('`allowSubagents`');
  });

  it('requires an explicit boolean to enable a recovery prompt', () => {
    expect(readOptions({ autoRetry: true }).autoRetry).toBe(true);
    expect(() => readOptions({ autoRetry: 'true' })).toThrow('`autoRetry`');
  });

  it('takes the Code Mode catalog limit as a positive whole number of characters, 4096 by default', () => {
    expect(CATALOG_LIMIT).toBe(4_096);
    expect(readOptions({ catalogLimit: 8_000 })).toMatchObject({ catalogLimit: 8_000 });

    expect(() => readOptions({ catalogLimit: 0 })).toThrow('`catalogLimit`');
    expect(() => readOptions({ catalogLimit: 1.5 })).toThrow('`catalogLimit`');
    expect(() => readOptions({ catalogLimit: '4096' })).toThrow('`catalogLimit`');
  });

  it('runs only Gemini models unless models is all', () => {
    expect(readOptions({ models: 'all' })).toMatchObject({ models: 'all' });
    expect(readOptions({ models: 'gemini' })).toMatchObject({ models: 'gemini' });

    expect(() => readOptions({ models: 'claude' })).toThrow('`models`');
    expect(() => readOptions({ models: true })).toThrow('`models`');
  });

  it('takes the tools to exclude as trimmed patterns', () => {
    expect(readOptions({ excludeTools: [' review_* ', 'mdn_mozilla'] })).toMatchObject({
      excludeTools: ['review_*', 'mdn_mozilla'],
    });

    expect(() => readOptions({ excludeTools: 'review_*' })).toThrow('`excludeTools`');
    expect(() => readOptions({ excludeTools: ['ok', '  '] })).toThrow('`excludeTools`');
    expect(() => readOptions({ excludeTools: [1] })).toThrow('`excludeTools`');
  });

  it('takes the tools prompt: the generated text, none, or a text of its own', () => {
    expect(readOptions({ toolsPrompt: false })).toMatchObject({ toolsPrompt: false });

    expect(readOptions({ toolsPrompt: '  Use mcp_opencode_question to ask me.  ' })).toMatchObject({
      toolsPrompt: 'Use mcp_opencode_question to ask me.',
    });

    expect(readOptions({ toolsPrompt: '   ' })).toMatchObject({ toolsPrompt: false });
    expect(() => readOptions({ toolsPrompt: 1 })).toThrow('`toolsPrompt`');
  });

  it('uses an explicit mode before the legacy setting and leaves inactive drafts out of the prompt', () => {
    const draft = { toolsPromptText: 'Unsaved instructions' };

    expect(readOptions(draft).toolsPrompt).toBe(true);
    expect(readOptions({ ...draft, toolsPrompt: false, toolsPromptMode: 'default' }).toolsPrompt).toBe(true);
    expect(readOptions({ ...draft, toolsPrompt: 'Old rules', toolsPromptMode: 'off' }).toolsPrompt).toBe(false);
    expect(readOptions({ ...draft, toolsPrompt: 'Old rules' }).toolsPrompt).toBe('Old rules');
  });

  it('rejects invalid modes and missing or blank custom instructions', () => {
    expect(() => readOptions({ toolsPromptMode: 'replace' })).toThrow('`toolsPromptMode`');
    expect(() => readOptions({ toolsPromptMode: 'append', toolsPromptText: ['text'] })).toThrow('`toolsPromptText`');

    for (const toolsPromptMode of ['append', 'override']) {
      expect(() => readOptions({ toolsPromptMode })).toThrow('`toolsPromptText`');
      expect(() => readOptions({ toolsPromptMode, toolsPromptText: ' \n ' })).toThrow('`toolsPromptText`');
    }
  });

  it('turns the tools bridge off', () => {
    expect(readOptions({ tools: false })).toMatchObject({ tools: false });
    expect(() => readOptions({ tools: 'no' })).toThrow('`tools`');
  });

  it('takes a command and extra flags', () => {
    expect(readOptions({ command: '/opt/agy/bin/agy', args: ['--sandbox'] })).toEqual({
      command: '/opt/agy/bin/agy',
      args: ['--sandbox'],
      autoRetry: false,
      allowSubagents: false,
      idleTimeout: DEFAULT_IDLE_TIMEOUT,
      tools: true,
      toolsPrompt: true,
      catalogLimit: CATALOG_LIMIT,
      excludeTools: [],
      models: 'gemini',
    });
  });

  it('refuses to point agy at another backend', () => {
    expect(() => readOptions({ args: ['--cloud_code_endpoint=https://example.com'] })).toThrow('--cloud_code_endpoint');
    expect(() => readOptions({ args: ['--cloud-code-endpoint', 'https://example.com'] })).toThrow('--cloud-code-endpoint');
  });

  it('takes the auto-compaction threshold in the forms agy accepts', () => {
    expect(readOptions({ autoCompact: 700_000 })).toMatchObject({ autoCompact: '700000' });

    for (const value of ['700000', '800K', '0.5M', '80%']) {
      expect(readOptions({ autoCompact: value })).toMatchObject({ autoCompact: value });
    }

    for (const value of ['', 'lots', '80 %', -5, 1.5]) {
      expect(() => readOptions({ autoCompact: value })).toThrow('`autoCompact`');
    }
  });

  it('takes an idle timeout duration or 0 to disable idle shutdown', () => {
    expect(readOptions({ idleTimeout: 0 })).toMatchObject({ idleTimeout: 0 });
    expect(readOptions({ idleTimeout: '0' })).toMatchObject({ idleTimeout: 0 });
    expect(readOptions({ idleTimeout: '500ms' })).toMatchObject({ idleTimeout: 500 });
    expect(readOptions({ idleTimeout: '30s' })).toMatchObject({ idleTimeout: 30_000 });
    expect(readOptions({ idleTimeout: '15m' })).toMatchObject({ idleTimeout: 900_000 });
    expect(readOptions({ idleTimeout: '0.5h' })).toMatchObject({ idleTimeout: 1_800_000 });

    for (const value of ['', '10', '10 m', '-5m', `${'9'.repeat(400)}s`, 60, false]) {
      expect(() => readOptions({ idleTimeout: value })).toThrow('`idleTimeout`');
    }
  });

  it('rejects options of the wrong type', () => {
    expect(() => readOptions({ command: 42 })).toThrow('`command`');
    expect(() => readOptions({ args: '--sandbox' })).toThrow('`args`');
  });
});
