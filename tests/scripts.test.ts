import { globSync } from 'node:fs';
import { join, sep } from 'node:path';

import { describe, expect, it } from 'vite-plus/test';

const files = globSync('**/*.ts', { cwd: new URL('../scripts/', import.meta.url) });

describe('script layout', () => {
  it('keeps each script and its tests together in a dedicated domain subfolder', () => {
    for (const file of files) {
      const parts = file.split(sep);
      const [domain, name, filename] = parts;

      if (parts.length !== 3 || !domain || !name) {
        throw new Error(`Expected scripts/<domain>/<name>/<name>.ts, found scripts/${file}`);
      }

      expect([`${name}.ts`, `${name}.test.ts`, `${name}.types.ts`]).toContain(filename);
      expect(files).toContain(join(domain, name, `${name}.ts`));
      expect(files).toContain(join(domain, name, `${name}.test.ts`));
    }
  });
});
