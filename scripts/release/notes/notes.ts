import { readFile, writeFile } from 'node:fs/promises';

import packageJson from '../../../package.json' with { type: 'json' };
import { assetName, changelogSection } from '../metadata/metadata.ts';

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

if (import.meta.main) {
  const output = process.argv[2];

  if (!output) {
    throw new Error('Name the file to write the notes to.');
  }

  console.log(await writeReleaseNotes(output));
}
