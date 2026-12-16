import { readFile, writeFile } from 'node:fs/promises';

import packageJson from '../../../package.json' with { type: 'json' };

import type { ReleaseTarget, Repository } from './metadata.types.ts';

/**
 * Selects the release server without forwarding the clone's named credential to an override.
 *
 * @param override The optional `RELEASE_URL` for this invocation.
 * @param localUrl The clone's configured server, or an empty string if unset.
 * @param localTokenEnv The clone's token variable name, defaulting to `RELEASE_TOKEN`.
 *
 * @returns The destination and token variable name, or `null` for a missing or invalid server.
 */
export function releaseTarget(override: string | undefined, localUrl: string, localTokenEnv: string): ReleaseTarget | null {
  const url = URL.parse(override || localUrl);

  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || /[?#]/.test(url.href)) {
    return null;
  }

  return { base: url.href.replace(/\/+$/, ''), tokenEnv: override ? 'RELEASE_TOKEN' : localTokenEnv };
}

/**
 * The CHANGELOG.md section of a version: everything under its `## <version>` heading up to the next `## ` heading,
 * trimmed.
 *
 * @param changelog The whole CHANGELOG.md.
 * @param version The version, as in package.json (`0.1.0`).
 *
 * @returns The section, or `null` when there is none or it is empty.
 */
export function changelogSection(changelog: string, version: string): string | null {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `## ${version}`);

  if (start === -1) {
    return null;
  }

  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('## '));
  const section = (end === -1 ? rest : rest.slice(0, end)).join('\n').trim();

  return section.length > 0 ? section : null;
}

/**
 * The repository a Git remote points at, for SSH (`host:owner/name.git`, `ssh://git@host:port/owner/name.git`) and
 * HTTP remotes alike.
 *
 * @param remote The remote's URL, as `git remote get-url` prints it.
 *
 * @returns The owner and name, or `null` for anything else.
 */
export function repositoryOf(remote: string): Repository | null {
  const match = /[:/]([^/:\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(remote.trim());
  const [, owner, name] = match ?? [];

  return owner && name ? { owner, name } : null;
}

/**
 * The file name the plugin is published under in a release: the package name and the version, so a downloaded copy
 * says what it is.
 *
 * @param packageName The `name` in package.json.
 * @param version The `version` in package.json.
 *
 * @returns The asset name (`opencode-plugin-antigravity-acp-0.1.0.js`).
 */
export function assetName(packageName: string, version: string): string {
  // A scoped name (`@josegalre/x`) cannot be a file name: the scope is left out.
  const name = packageName.slice(packageName.lastIndexOf('/') + 1);

  return `${name}-${version}.js`;
}

/**
 * Prepares the same notes and asset name as `pnpm release` for the GitHub release.
 *
 * @param output Where to write the current version's CHANGELOG.md section.
 *
 * @returns The name to attach the plugin file under.
 */
export async function writeReleaseNotes(output: string): Promise<string> {
  const { name, version } = packageJson;

  const changelog = await readFile(new URL('../../../CHANGELOG.md', import.meta.url), 'utf8');
  const notes = changelogSection(changelog, version);

  if (!notes) {
    throw new Error(`CHANGELOG.md has no section for ${version}.`);
  }

  await writeFile(output, `${notes}\n`);

  return assetName(name, version);
}
