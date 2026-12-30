import { readFileSync } from 'node:fs';

import { defineConfig } from 'vite-plus';

import type { PackUserConfig } from 'vite-plus/pack';

/**
 * Network modules: the plugin never contacts Google or Antigravity itself (see AGENTS.md).
 */
const NETWORK_MODULES = [
  'node:http',
  'node:https',
  'node:http2',
  'node:dgram',
  'node:tls',
  'http',
  'https',
  'http2',
  'dgram',
  'tls',
  'undici',
];

/**
 * `node:net` is allowed only for the tools bridge's Unix socket or Windows named pipe.
 */
const SOCKET_MODULES = ['node:net', 'net'];

/**
 * The `eslint/no-restricted-imports` setting that rejects `modules`.
 *
 * @param modules The module specifiers to reject.
 *
 * @returns The rule's severity and options.
 */
function restrictedImports(modules: readonly string[]): ['error', { paths: Array<{ name: string; message: string }> }] {
  return [
    'error',
    {
      paths: modules.map((name) => ({ name, message: 'The plugin makes no network requests; agy does (see AGENTS.md).' })),
    },
  ];
}

/**
 * Every dependency is bundled into `dist/index.js`, so the file carries their licenses.
 */
const BUNDLED_LICENSES = [
  ['@agentclientprotocol/sdk', 'https://github.com/agentclientprotocol/typescript-sdk'],
  ['diff', 'https://github.com/kpdecker/jsdiff'],
  ['zod', 'https://github.com/colinhacks/zod'],
].map(([name, url]) => `Includes ${name} (${url}):\n${readFileSync(`node_modules/${name}/LICENSE`, 'utf8').trimEnd()}`);

/**
 * The modules the TUI part imports from OpenCode's TUI instead of bundling them.
 */
const TUI_MODULES = ['@opentui/solid', 'solid-js'];

/**
 * What every part's build shares: one self-contained ESM file that imports only Node built-ins.
 */
const PACK = {
  clean: true,
  deps: {
    alwaysBundle: [/.*/],
    onlyBundle: false,
    onlyImport: [],
  },
  dts: false,
  fixedExtension: false,
  format: ['esm'],
  inputOptions: {
    experimental: {
      attachDebugInfo: 'none',
    },
  },
  minify: true,
  platform: 'node',
  root: 'src',
  sourcemap: false,
  target: 'node26',
} satisfies PackUserConfig;

export default defineConfig({
  pack: [
    {
      ...PACK,
      banner: {
        js: `/*\n${BUNDLED_LICENSES.join('\n\n')}\n*/`,
      },
      entry: {
        index: 'src/index.ts',
      },
    },
    {
      ...PACK,
      /**
       * OpenCode's TUI hands its plugins its own `@opentui/solid` and `solid-js`, so they stay imports, and nothing
       * else may.
       */
      deps: {
        neverBundle: TUI_MODULES,
        onlyBundle: false,
        onlyImport: TUI_MODULES,
      },
      entry: {
        tui: 'src/tui.ts',
      },
      /**
       * OpenTUI's runtime plugin finds those imports with `/(from\s+["'])/`, which needs the space a minifier drops
       * (`from"solid-js"`): left as is, they load the package's own copies, whose Solid context has no renderer.
       */
      minify: false,
    },
  ],
  lint: {
    env: {
      node: true,
      vitest: true,
    },
    plugins: ['eslint', 'jsdoc', 'node', 'oxc', 'promise', 'typescript', 'unicorn', 'import', 'vitest'],
    categories: {
      correctness: 'error',
      nursery: 'error',
      suspicious: 'warn',
    },
    options: {
      typeAware: true,
      typeCheck: true,
      denyWarnings: true,
    },
    rules: {
      /**
       * Prevent circular dependencies, which can cause runtime errors and make code harder to understand.
       */
      'import/no-cycle': 'error',
      /**
       * ACP names its extension field `_meta`.
       */
      'eslint/no-underscore-dangle': ['warn', { allow: ['_meta'] }],
      /**
       * No network modules anywhere, and `node:net` only in the bridge's socket modules (override below).
       */
      'eslint/no-restricted-imports': restrictedImports([...NETWORK_MODULES, ...SOCKET_MODULES]),
    },
    ignorePatterns: [
      '**/.git',
      '**/.vscode',
      '**/client.d.ts',
      '**/build',
      '**/coverage',
      '**/dist',
      '**/node_modules',
      '**/pnpm-lock.*',
    ],
    overrides: [
      {
        files: ['src/mcp/bridge/**', 'src/mcp/server/**'],
        rules: {
          'eslint/no-restricted-imports': restrictedImports(NETWORK_MODULES),
        },
      },
      {
        files: ['**/*.test.ts', 'tests/**', 'scripts/**'],
        rules: {
          'typescript/restrict-template-expressions': 'off',
          'typescript/no-base-to-string': 'off',
          'typescript/no-unsafe-type-assertion': 'off',
          'eslint/no-shadow': 'off',
        },
      },
    ],
  },
  fmt: {
    printWidth: 128,
    tabWidth: 2,
    useTabs: false,
    semi: true,
    singleQuote: true,
    quoteProps: 'consistent',
    trailingComma: 'all',
    sortImports: {
      newlinesBetween: true,
      groups: ['builtin', 'external', 'internal', 'parent', 'sibling', 'index', 'type'],
    },
    ignorePatterns: ['dist/**', 'pnpm-lock.yaml'],
  },
  test: {
    coverage: {
      include: ['src/**/*.ts', 'scripts/**/*.ts'],
      exclude: [
        '**/node_modules/**',
        '**/build/**',
        '**/dist/**',
        '**/.{git,cache,output,temp}/**',
        '**/*.test.ts',
        '**/*.types.ts',
        'src/index.ts',
        'src/tui.ts',
        '**/*.json',
      ],
      thresholds: {
        branches: 100,
        functions: 100,
        lines: 100,
        perFile: true,
        statements: 100,
      },
    },
    environment: 'node',
    globals: true,
    include: ['src/**/*.test.ts', 'scripts/**/*.test.ts', 'tests/**/*.test.ts'],
    testTimeout: 30_000,
  },
  staged: {
    '*': 'vp fmt --no-error-on-unmatched-pattern',
  },
});
