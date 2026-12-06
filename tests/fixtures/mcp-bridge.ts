// The tools bridge's MCP server for tests: what `dist/index.js` runs when `agy` starts it with
// `--antigravity-acp-bridge --socket … --session … --token …`, without the plugin bundle.
import { runMcpServer } from '../../src/mcp/server/server.ts';

await runMcpServer({ input: process.stdin, output: process.stdout, args: process.argv.slice(2), log: console.error });
process.exit(0);
