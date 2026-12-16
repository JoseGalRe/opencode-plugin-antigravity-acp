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

const git = new Map<string, string>();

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

  git.clear();
  git.set('branch', 'main');
  git.set('remote', 'git@example.org:team/plugin.git');
  git.set('rev-parse', 'abc1234');
  run.mockImplementation((command, args) => (command === 'git' ? (git.get(args[0] ?? '') ?? '') : ''));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('publish to origin', () => {
  it('refuses an incomplete package manifest before consulting Git', async () => {
    read.mockResolvedValueOnce('{"name":"plugin"}');

    await expect(import('./publish.ts')).rejects.toThrow('exit 1');
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('package.json has no name or version'));
    expect(run).not.toHaveBeenCalled();
  });

  it('requires release notes even if the changelog cannot be read', async () => {
    read.mockResolvedValueOnce('{"name":"plugin","version":"1.2.3"}').mockRejectedValueOnce(new Error('ENOENT'));

    await expect(import('./publish.ts')).rejects.toThrow('exit 1');
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('CHANGELOG.md has no section for 1.2.3'));
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    ['branch', '', 'HEAD is detached'],
    ['remote', 'local', 'no owner/repository'],
    ['tag', 'v1.2.3', 'already points at def5678'],
  ])('stops before pushing with an invalid %s', async (command, output, message) => {
    git.set(command, output);
    git.set('rev-list', 'def5678');

    await expect(import('./publish.ts')).rejects.toThrow('exit 1');
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(message));
    expect(run.mock.calls.some(([, args]) => args[0] === 'push')).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it('previews the asset and notes without credentials or side effects', async () => {
    vi.spyOn(process, 'argv', 'get').mockReturnValue(['node', 'publish.ts', '--dry-run']);
    vi.stubEnv('RELEASE_URL', undefined);
    vi.stubEnv('RELEASE_TOKEN', undefined);

    await expect(import('./publish.ts')).rejects.toThrow('exit 0');
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining(`publish ${asset}:\n\nRelease notes`));
    expect(run.mock.calls.map(([, args]) => args[0])).toEqual(['status', 'branch', 'remote', 'rev-parse', 'tag']);
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    ['RELEASE_URL', 'Set RELEASE_URL'],
    ['RELEASE_TOKEN', 'RELEASE_TOKEN is not set'],
  ])('requires %s before pushing when no clone settings exist', async (key, message) => {
    vi.stubEnv(key, undefined);

    await expect(import('./publish.ts')).rejects.toThrow('exit 1');
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(message));
    expect(run.mock.calls.some(([, args]) => args[0] === 'push')).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it('stops on a failed lookup instead of creating a release', async () => {
    request.mockResolvedValueOnce(new Response(null, { status: 503 }));

    await expect(import('./publish.ts')).rejects.toThrow('exit 1');
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('GET /releases/tags/v1.2.3 answered 503'));
    expect(request).toHaveBeenCalledOnce();
  });

  it('refuses malformed release metadata before editing', async () => {
    request.mockResolvedValueOnce(Response.json({ id: 42 }));

    await expect(import('./publish.ts')).rejects.toThrow('exit 1');
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('invalid release'));
    expect(request).toHaveBeenCalledOnce();
  });

  it('stops if the release disappears during the update', async () => {
    request.mockResolvedValueOnce(Response.json(release)).mockResolvedValueOnce(new Response(null, { status: 404 }));

    await expect(import('./publish.ts')).rejects.toThrow('exit 1');
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('PATCH /releases/42 answered 404'));
    expect(request).toHaveBeenCalledTimes(2);
  });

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
    git.set('tag', 'v1.2.3');
    git.set('rev-list', 'abc1234');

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

    expect(run.mock.calls.some(([, args]) => args[0] === 'tag' && args[1] === '-a')).toBe(false);
    expect(request.mock.calls.map(([url, init]) => [init?.method ?? 'GET', url])).toEqual([
      ['GET', `${api}/tags/v1.2.3`],
      ['PATCH', `${api}/42`],
      ['DELETE', `${api}/42/assets/8`],
      ['POST', `${api}/42/assets?name=${asset}`],
    ]);
  });
});
