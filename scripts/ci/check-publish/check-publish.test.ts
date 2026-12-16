import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import packageJson from '../../../package.json' with { type: 'json' };

const appendFile = vi.hoisted(() => vi.fn<(path: string, data: string) => Promise<void>>());

vi.mock('node:fs/promises', () => ({ appendFile }));

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('GITHUB_REF_NAME', `v${packageJson.version}`);
  vi.stubEnv('GITHUB_OUTPUT', 'output');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('npm publish check', () => {
  it('stops before querying npm without a workflow output file', async () => {
    const lookup = vi.fn<typeof fetch>();

    vi.stubEnv('GITHUB_OUTPUT', undefined);
    vi.stubGlobal('fetch', lookup);

    await expect(import('./check-publish.ts')).rejects.toThrow('GITHUB_OUTPUT');
    expect(lookup).not.toHaveBeenCalled();
  });

  it('stops a mismatched tag before querying npm', async () => {
    const lookup = vi.fn<typeof fetch>();

    vi.stubEnv('GITHUB_REF_NAME', 'v-wrong');
    vi.stubGlobal('fetch', lookup);

    await expect(import('./check-publish.ts')).rejects.toThrow('does not match');
    expect(lookup).not.toHaveBeenCalled();
    expect(appendFile).not.toHaveBeenCalled();
  });

  it.each([
    { status: 404, exists: false },
    { status: 200, exists: true },
  ])('reports exists=$exists for HTTP $status', async ({ status, exists }) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(Response.json({ version: packageJson.version }, { status })),
    );

    await import('./check-publish.ts');

    expect(appendFile).toHaveBeenCalledWith('output', `exists=${exists}\n`);
    expect(log).toHaveBeenCalledTimes(exists ? 1 : 0);
  });

  it.each([200, 403, 503])('does not authorize publishing on an unexpected response (HTTP %i)', async (status) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json({}, { status })));

    await expect(import('./check-publish.ts')).rejects.toThrow('npm');
    expect(appendFile).not.toHaveBeenCalled();
  });
});
