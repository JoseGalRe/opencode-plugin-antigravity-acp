import { execFileSync, spawnSync } from 'node:child_process';
import { copyFile } from 'node:fs/promises';

import packageJson from '../../../package.json' with { type: 'json' };
import { writeReleaseNotes } from '../../release/metadata/metadata.ts';

function releaseState(tag: string, asset: string): 'missing' | 'draft' | 'published' {
  const view = spawnSync('gh', ['release', 'view', tag, '--json', 'isDraft,assets'], { encoding: 'utf8' });

  if (view.error) {
    throw view.error;
  }

  if (view.status === 1 && view.stderr.trim() === 'release not found') {
    return 'missing';
  }

  if (view.status !== 0) {
    throw new Error(`Could not read release ${tag}: ${view.stderr}`);
  }

  const release: unknown = JSON.parse(view.stdout);

  if (
    !release ||
    typeof release !== 'object' ||
    !('isDraft' in release) ||
    typeof release.isDraft !== 'boolean' ||
    !('assets' in release) ||
    !Array.isArray(release.assets)
  ) {
    throw new Error(`Unexpected release metadata for ${tag}`);
  }

  if (release.isDraft) {
    return 'draft';
  }

  const attached = release.assets.some(
    (file: unknown) => file && typeof file === 'object' && 'name' in file && file.name === asset,
  );

  if (!attached) {
    throw new Error(`Published release ${tag} is immutable and missing ${asset}. Ship a new version.`);
  }

  return 'published';
}

const tag = `v${packageJson.version}`;

if (process.env['GITHUB_REF_NAME'] !== tag) {
  throw new Error(`Expected the release tag ${tag}`);
}

const notes = 'notes.md';
const asset = await writeReleaseNotes(notes);
const state = releaseState(tag, asset);

const edit = ['--title', tag, '--notes-file', notes];

if (state !== 'published') {
  await copyFile('artifact/index.js', asset);
}

if (state === 'missing') {
  execFileSync('gh', ['release', 'create', tag, asset, '--draft', '--verify-tag', ...edit], { stdio: 'inherit' });
} else {
  execFileSync('gh', ['release', 'edit', tag, ...edit], { stdio: 'inherit' });

  if (state === 'draft') {
    execFileSync('gh', ['release', 'upload', tag, asset, '--clobber'], { stdio: 'inherit' });
  }
}

if (state !== 'published') {
  execFileSync('gh', ['release', 'edit', tag, '--draft=false'], { stdio: 'inherit' });
}
