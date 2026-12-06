import { fileURLToPath } from 'node:url';

import { BRIDGE_FLAG } from './mcp/bridge/bridge.types.ts';
import { runMcpServer } from './mcp/server/server.ts';
import { createSetup } from './plugin/setup/setup.ts';

import type { Plugin } from '@opencode/plugin';

/**
 * The OpenCode server plugin. OpenCode loads it from this package's default export; it exports nothing else.
 */
const plugin: Plugin.Plugin = {
  id: '@josegalre/opencode-plugin-antigravity-acp',
  // This file, once bundled, is also what `agy` runs as the tools bridge's MCP server.
  setup: createSetup(fileURLToPath(import.meta.url)),
};

// The same file is the tools bridge's MCP server when `agy` runs it as a program with `--antigravity-acp-bridge`;
// imported by OpenCode it is never the main module, so the plugin never turns into the bridge.
if (import.meta.main && process.argv.includes(`--${BRIDGE_FLAG}`)) {
  await runMcpServer({ input: process.stdin, output: process.stdout, args: process.argv.slice(2), log: console.error });
  process.exit(0);
}

export default plugin;
