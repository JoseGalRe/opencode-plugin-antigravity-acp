import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vite-plus/test';

import packageJson from '../../../package.json' with { type: 'json' };

const SCRIPT = fileURLToPath(new URL('./notes.ts', import.meta.url));

describe('release notes', () => {
  it('writes only the current release to the requested file, even outside the repository', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'release-notes-'));

    try {
      const asset = execFileSync(process.execPath, [SCRIPT, 'notes.md'], { cwd, encoding: 'utf8' });
      const notes = readFileSync(join(cwd, 'notes.md'), 'utf8');
      const changelog = readFileSync(new URL('../../../CHANGELOG.md', import.meta.url), 'utf8');

      expect(asset.trim()).toBe(`opencode-plugin-antigravity-acp-${packageJson.version}.js`);
      expect(notes).toMatch(/^### /);
      expect(notes).not.toMatch(/^## /m);
      expect(changelog).toContain(`## ${packageJson.version}\n\n${notes}`);
    } finally {
      rmSync(cwd, { force: true, recursive: true });
    }
  });
});
