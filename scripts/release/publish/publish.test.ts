import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

const { run, read } = vi.hoisted(() => ({
  run: vi.fn<(command: string, args: string[]) => string>(),
  read: vi.fn<(path: string) => Promise<string | Buffer>>(),
}));

vi.mock('node:child_process', () => ({ execFileSync: run }));
vi.mock('node:fs/promises', () => ({ readFile: read }));

const request = vi.fn<typeof fetch>();
const asset = 'plugin-1.2.3.js';
const api = 'https://example.org/git/api/v1/repos/team/plugin/releases';

const release = {
  id: 42,
  html_url: 'https://example.org/git/team/plugin/releases/tag/v1.2.3',
  assets: [],
};

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('fetch', request);
  vi.stubEnv('RELEASE_URL', 'https://example.org/git/');
  vi.stubEnv('RELEASE_TOKEN', 'test-only');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(process, 'exit').mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });

  read.mockImplementation(async (path) => {
    if (path.endsWith('/package.json')) {
      return JSON.stringify({ name: '@team/plugin', version: '1.2.3' });
    }

    if (path.endsWith('/CHANGELOG.md')) {
      return '## 1.2.3\n\nRelease notes\n';
    }

    if (path.endsWith('/dist/index.js')) {
      return Buffer.from('built plugin');
    }

    throw new Error(`Unexpected file: ${path}`);
  });

  run.mockImplementation((command, args) => {
    switch (`${command} ${args[0]}`) {
      case 'git branch':
        return 'main';
      case 'git remote':
        return 'git@example.org:team/plugin.git';
      case 'git rev-parse':
        return 'abc1234';
      default:
        return '';
    }
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('publish to origin', () => {
  it('refuses a dirty tree before any push or upload', async () => {
    run.mockReturnValueOnce(' M package.json');

    await expect(import('./publish.ts')).rejects.toThrow('exit 1');
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('uncommitted changes'));
    expect(run).toHaveBeenCalledTimes(1);
    expect(request).not.toHaveBeenCalled();
  });

  it('creates a missing release and attaches the built server under its versioned name', async () => {
    request
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json(release))
      .mockResolvedValueOnce(new Response(null, { status: 201 }));

    await import('./publish.ts');

    expect(request.mock.calls.map(([url]) => url)).toEqual([`${api}/tags/v1.2.3`, api, `${api}/42/assets?name=${asset}`]);

    const create = request.mock.calls[1]?.[1];
    const upload = request.mock.calls[2]?.[1];

    expect(create?.method).toBe('POST');
    expect(JSON.parse(String(create?.body))).toMatchObject({ tag_name: 'v1.2.3', body: 'Release notes' });
    expect(new Headers(create?.headers).get('Authorization')).toBe('token test-only');

    const file = upload?.body instanceof FormData && upload.body.get('attachment');

    expect(file).toBeInstanceOf(File);
    expect(file instanceof File && file.name).toBe(asset);
    expect(file instanceof File && (await file.text())).toBe('built plugin');
  });

  it('updates an existing release and replaces only the matching asset', async () => {
    const existing = {
      ...release,
      assets: [
        { id: 7, name: 'other.js' },
        { id: 8, name: asset },
      ],
    };

    request
      .mockResolvedValueOnce(Response.json(existing))
      .mockResolvedValueOnce(Response.json(existing))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 201 }));

    await import('./publish.ts');

    expect(request.mock.calls.map(([url, init]) => [init?.method ?? 'GET', url])).toEqual([
      ['GET', `${api}/tags/v1.2.3`],
      ['PATCH', `${api}/42`],
      ['DELETE', `${api}/42/assets/8`],
      ['POST', `${api}/42/assets?name=${asset}`],
    ]);
  });
});
