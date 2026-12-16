import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import packageJson from '../../../package.json' with { type: 'json' };
import { assetName } from '../../release/metadata/metadata.ts';

const tag = `v${packageJson.version}`;
const asset = assetName(packageJson.name, packageJson.version);

const { copyFile, view, write } = vi.hoisted(() => ({
  copyFile: vi.fn<(source: string, target: string) => Promise<void>>(),
  view: vi.fn<() => { error?: Error; status: number | null; stdout?: string; stderr?: string }>(),
  write: vi.fn<(command: string, args: string[]) => void>(),
}));

vi.mock('node:child_process', () => ({ execFileSync: write, spawnSync: view }));
vi.mock('node:fs/promises', () => ({
  copyFile,
  readFile: () => Promise.resolve(`## ${packageJson.version}\n\nRelease notes`),
  writeFile: vi.fn<() => Promise<void>>(),
}));

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('GITHUB_REF_NAME', tag);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe('GitHub release', () => {
  it('rejects a different tag before contacting GitHub', async () => {
    vi.stubEnv('GITHUB_REF_NAME', 'v-wrong');

    await expect(import('./github-release.ts')).rejects.toThrow(`Expected the release tag ${tag}`);
    expect(view).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('propagates a failure to start the GitHub CLI', async () => {
    const error = new Error('spawnSync gh ENOENT');

    view.mockReturnValue({ error, status: null });

    await expect(import('./github-release.ts')).rejects.toBe(error);
    expect(write).not.toHaveBeenCalled();
  });

  it('does not edit a draft with malformed asset metadata', async () => {
    view.mockReturnValue({ status: 0, stdout: JSON.stringify({ assets: null, isDraft: true }) });

    await expect(import('./github-release.ts')).rejects.toThrow('Unexpected release metadata');
    expect(write).not.toHaveBeenCalled();
  });

  it('creates a draft with the exact build before publishing it', async () => {
    view.mockReturnValue({ status: 1, stderr: 'release not found\n' });

    await import('./github-release.ts');

    expect(copyFile).toHaveBeenCalledWith('artifact/index.js', asset);
    expect(write.mock.calls.map((call) => call[1])).toEqual([
      ['release', 'create', tag, asset, '--draft', '--verify-tag', '--title', tag, '--notes-file', 'notes.md'],
      ['release', 'edit', tag, '--draft=false'],
    ]);
  });

  it('leaves a draft unpublished if the upload fails on a rerun', async () => {
    view.mockReturnValue({ status: 0, stdout: JSON.stringify({ isDraft: true, assets: [] }) });

    write
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => {
        throw new Error('upload failed');
      });

    await expect(import('./github-release.ts')).rejects.toThrow('upload failed');
    expect(write.mock.calls[1]?.[1]).toEqual(['release', 'upload', tag, asset, '--clobber']);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('only edits the notes and title when the immutable asset exists', async () => {
    view.mockReturnValue({ status: 0, stdout: JSON.stringify({ isDraft: false, assets: [{ name: asset }] }) });

    await import('./github-release.ts');

    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]?.[1]).toEqual(['release', 'edit', tag, '--title', tag, '--notes-file', 'notes.md']);
    expect(copyFile).not.toHaveBeenCalled();
  });

  it('does not attempt to replace an immutable release missing its asset', async () => {
    view.mockReturnValue({ status: 0, stdout: JSON.stringify({ isDraft: false, assets: [] }) });

    await expect(import('./github-release.ts')).rejects.toThrow('immutable');
    expect(write).not.toHaveBeenCalled();
  });

  it('does not mistake a failed lookup for an absent release', async () => {
    view.mockReturnValue({ status: 1, stderr: 'connection refused' });

    await expect(import('./github-release.ts')).rejects.toThrow('connection refused');
    expect(write).not.toHaveBeenCalled();
  });
});
