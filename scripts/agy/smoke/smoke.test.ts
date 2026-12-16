import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vite-plus/test';

const SCRIPT = fileURLToPath(new URL('./smoke.ts', import.meta.url));
const SERVER = new URL('../../../tests/fixtures/fake-agy.ts', import.meta.url);

describe('smoke', () => {
  it('reports the selected ACP server and only opens a session with --session', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'agy-smoke-'));
    const command = join(cwd, 'fake-agy.mjs');

    try {
      writeFileSync(command, `#!/usr/bin/env node\nimport ${JSON.stringify(SERVER.href)};\n`, { mode: 0o700 });

      const args = [SCRIPT, '--agy', command];

      const options = { cwd, encoding: 'utf8', timeout: 10_000 } as const;

      const info = execFileSync(process.execPath, args, options);

      expect(JSON.parse(info)).toMatchObject({ agentInfo: { name: 'Fake ACP Server' }, protocolVersion: 1 });
      expect(info).not.toContain('sessionId');

      const session = execFileSync(process.execPath, [...args, '--session'], options);

      expect(session).toContain('"sessionId": "fake-session-');
      expect(session).toContain('"current": "gemini-4-neon"');
      expect(session).toContain('"id": "thought_level"');
    } finally {
      rmSync(cwd, { force: true, recursive: true });
    }
  });
});
