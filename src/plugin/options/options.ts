import { MODEL_SCOPES } from '../../opencode/models/models.types.ts';
import { CATALOG_LIMIT, TOOLS_RULES } from '../../opencode/tools/tools.types.ts';

import { DEFAULT_IDLE_TIMEOUT } from './options.types.ts';

import type { ModelScope } from '../../opencode/models/models.types.ts';
import type { AntigravityOptions } from './options.types.ts';

/**
 * Flags the plugin never passes on: they would point `agy` at another backend.
 */
const REFUSED_FLAGS = ['--cloud_code_endpoint', '--cloud-code-endpoint'] as const;

/**
 * The forms `AGY_CLI_AUTO_COMPACT_OVERRIDE` accepts, per agy 1.5.16's release notes: a token count, a `K` or `M`
 * shorthand, or a percentage. `agy` checks the value against the model's window itself.
 */
const AUTO_COMPACT_PATTERN = /^(?:\d+|\d+(?:\.\d+)?[KM]|\d+(?:\.\d+)?%)$/;

/**
 * A duration with an explicit unit (`500ms`, `30s`, `10m`, `1h`). Bare non-zero numbers are refused so the unit is
 * never ambiguous.
 */
const DURATION_PATTERN = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/;

/**
 * Reads and checks the plugin's options.
 *
 * @param options The `options` of the plugin's entry in `opencode.json(c)`, as OpenCode passes them.
 *
 * @returns The options with their defaults.
 */
export function readOptions(options: Readonly<Record<string, unknown>>): AntigravityOptions {
  const {
    command = 'agy',
    args = [],
    autoCompact,
    autoRetry = false,
    allowSubagents = false,
    idleTimeout,
    tools = true,
    catalogLimit = CATALOG_LIMIT,
    excludeTools = [],
    models = 'gemini',
  } = options;

  if (!isModelScope(models)) {
    throw new Error('The antigravity plugin option `models` must be "gemini" (the default) or "all"');
  }

  if (typeof command !== 'string' || command.length === 0) {
    throw new Error('The antigravity plugin option `command` must be a non-empty string');
  }

  if (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string')) {
    throw new Error('The antigravity plugin option `args` must be an array of strings');
  }

  const refused = args.find((arg) => REFUSED_FLAGS.some((flag) => arg === flag || arg.startsWith(`${flag}=`)));

  if (refused) {
    throw new Error(`The antigravity plugin does not pass ${refused} to agy: it only talks to the default backend`);
  }

  if (typeof autoRetry !== 'boolean') {
    throw new Error('The antigravity plugin option `autoRetry` must be true or false');
  }

  if (typeof allowSubagents !== 'boolean') {
    throw new Error('The antigravity plugin option `allowSubagents` must be true or false');
  }

  if (typeof tools !== 'boolean') {
    throw new Error('The antigravity plugin option `tools` must be true or false');
  }

  if (
    !Array.isArray(excludeTools) ||
    !excludeTools.every((pattern) => typeof pattern === 'string' && pattern.trim().length > 0)
  ) {
    throw new Error('The antigravity plugin option `excludeTools` must be an array of non-empty strings');
  }

  if (typeof catalogLimit !== 'number' || !Number.isInteger(catalogLimit) || catalogLimit <= 0) {
    throw new Error('The antigravity plugin option `catalogLimit` must be a positive whole number of characters');
  }

  const timeout = idleTimeout === undefined ? DEFAULT_IDLE_TIMEOUT : readIdleTimeout(idleTimeout);
  const prompt = readToolsPrompt(options);
  const excluded = excludeTools.map((pattern) => pattern.trim());

  const read = {
    command,
    args,
    autoRetry,
    allowSubagents,
    idleTimeout: timeout,
    tools,
    toolsPrompt: prompt,
    catalogLimit,
    excludeTools: excluded,
    models,
  };

  return autoCompact === undefined ? read : { ...read, autoCompact: readAutoCompact(autoCompact) };
}

function isModelScope(value: unknown): value is ModelScope {
  return MODEL_SCOPES.some((scope) => scope === value);
}

function readAutoCompact(value: unknown): string {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
    return String(value);
  }

  if (typeof value === 'string' && AUTO_COMPACT_PATTERN.test(value)) {
    return value;
  }

  throw new Error(
    'The antigravity plugin option `autoCompact` must be a token count (700000), a K or M shorthand (800K, 0.5M) or a percentage (80%)',
  );
}

function readToolsPrompt(options: Readonly<Record<string, unknown>>): boolean | string {
  const { toolsPrompt = true, toolsPromptMode, toolsPromptText } = options;

  if (toolsPromptText !== undefined && typeof toolsPromptText !== 'string') {
    throw new Error('The antigravity plugin option `toolsPromptText` must be a string');
  }

  switch (toolsPromptMode) {
    case 'default': {
      return true;
    }

    case 'off': {
      return false;
    }

    case 'append':
    case 'override': {
      const text = toolsPromptText?.trim();

      if (!text) {
        throw new Error(`The antigravity plugin option \`toolsPromptText\` must be non-empty in "${toolsPromptMode}" mode`);
      }

      return toolsPromptMode === 'append' ? `${TOOLS_RULES}\n\n${text}` : text;
    }

    case undefined: {
      // Older configurations use a boolean or the replacement text itself.
      if (typeof toolsPrompt === 'boolean') {
        return toolsPrompt;
      }

      if (typeof toolsPrompt === 'string') {
        return toolsPrompt.trim() || false;
      }

      throw new Error('The antigravity plugin option `toolsPrompt` must be true, false or a string');
    }

    default: {
      throw new Error('The antigravity plugin option `toolsPromptMode` must be "default", "append", "override" or "off"');
    }
  }
}

function durationUnitMs(unit: string): number {
  if (unit === 'ms') {
    return 1;
  }

  if (unit === 's') {
    return 1_000;
  }

  if (unit === 'm') {
    return 60_000;
  }

  return 3_600_000;
}

function readIdleTimeout(value: unknown): number {
  if (value === 0 || value === '0') {
    return 0;
  }

  if (typeof value === 'string') {
    const match = DURATION_PATTERN.exec(value);

    if (match) {
      const amount = Number(match[1]);

      if (Number.isFinite(amount)) {
        return Math.round(amount * durationUnitMs(String(match[2])));
      }
    }
  }

  throw new Error(
    "The antigravity plugin option `idleTimeout` must be 0 or a duration with a unit ('30s', '10m', '1h', '500ms')",
  );
}
