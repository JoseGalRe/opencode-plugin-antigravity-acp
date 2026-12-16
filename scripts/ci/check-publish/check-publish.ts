import { appendFile } from 'node:fs/promises';

import packageJson from '../../../package.json' with { type: 'json' };

const { name, version } = packageJson;

const { GITHUB_REF_NAME: tag, GITHUB_OUTPUT: output } = process.env;

if (tag !== `v${version}`) {
  throw new Error(`Tag ${tag} does not match package.json (v${version})`);
}

if (!output) {
  throw new Error('GITHUB_OUTPUT is not set.');
}

/**
 * Read public metadata anonymously, without the placeholder token in setup-node's npmrc.
 */
const response = await fetch(`https://registry.npmjs.org/${name}/${version}`, {
  redirect: 'error',
  signal: AbortSignal.timeout(30_000),
});

if (response.status !== 404) {
  if (!response.ok) {
    throw new Error(`npm lookup for ${name}@${version} failed with HTTP ${response.status}`);
  }

  const metadata: unknown = await response.json();

  if (!metadata || typeof metadata !== 'object' || !('version' in metadata) || metadata.version !== version) {
    throw new Error(`Unexpected npm metadata for ${name}@${version}`);
  }

  console.log(`${name}@${version} is already on npm: nothing to publish`);
}

await appendFile(output, `exists=${response.ok}\n`);
