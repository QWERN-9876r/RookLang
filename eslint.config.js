import js from '@eslint/js'
import stylistic from '@stylistic/eslint-plugin'
import { defineConfig } from 'eslint/config'
import tseslint from 'typescript-eslint'

export default defineConfig(
  {
    ignores: [
      'dist',
      'coverage',
      'examples/**/*.js',
      'site/dist',
      'packages/liquid-glass-rook/dist',
      'editors/vscode/dist',
      'editors/chrome/dist',
      'editors/firefox/dist',
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true },
    },
    plugins: { '@stylistic': stylistic },
    rules: {
      // Prettier keeps blank lines but never adds them, so `eslint --fix` does: around groups of
      // declarations, after blocks, before `return` and between the cases of a `switch` (but not
      // after an empty case that falls through).
      '@stylistic/padding-line-between-statements': [
        'error',
        { blankLine: 'always', prev: '*', next: ['return', 'const', 'let'] },
        { blankLine: 'always', prev: ['const', 'let', 'block-like'], next: '*' },
        { blankLine: 'any', prev: ['const', 'let'], next: ['const', 'let'] },
        {
          blankLine: 'always',
          prev: { selector: 'SwitchCase[consequent.length>0]' },
          next: ['case', 'default'],
        },
      ],
      // The compiler is built around `switch (node.kind)` — missing cases should be an error,
      // unless the switch has a `default` branch on purpose.
      '@typescript-eslint/switch-exhaustiveness-check': [
        'error',
        { considerDefaultExhaustiveForUnions: true },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
      // Files stay short: split one by responsibility before it grows past 400 lines (the same
      // limit for .rk, CSS and JSON is checked by tests/repository.test.ts).
      'max-lines': ['error', { max: 400 }],
    },
  },
  {
    files: ['**/*.js', '**/*.mjs'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    files: ['examples/http-cart/**/*.mjs'],
    languageOptions: {
      globals: Object.fromEntries(
        ['Bun', 'URL', 'Response', 'console'].map((name) => [name, 'readonly']),
      ),
    },
  },
  {
    files: ['site/examples/**/js/**/*.js', 'site/src/map-editor/**/*.js'],
    languageOptions: {
      globals: Object.fromEntries(
        [
          'AbortController',
          'AbortSignal',
          'clearTimeout',
          'console',
          'document',
          'ImageData',
          'MessageChannel',
          'ResizeObserver',
          'TextEncoder',
          'cancelAnimationFrame',
          'matchMedia',
          'requestAnimationFrame',
          'structuredClone',
          'navigator',
          'performance',
          'self',
          'setInterval',
          'setTimeout',
          'URL',
          'Worker',
        ].map((name) => [name, 'readonly']),
      ),
    },
  },
  {
    files: ['site/public/coi-serviceworker.js'],
    languageOptions: {
      globals: Object.fromEntries(
        [
          'console',
          'document',
          'fetch',
          'Headers',
          'HTMLScriptElement',
          'navigator',
          'Response',
          'self',
          'URL',
          'window',
        ].map((name) => [name, 'readonly']),
      ),
    },
  },
  // The runtime that compiled code imports runs in browsers, their workers and Node: it uses only
  // what they all have, and checks for the rest with `typeof`.
  {
    files: ['src/runtime/**/*.js'],
    languageOptions: {
      globals: Object.fromEntries(
        [
          'AbortController',
          'BroadcastChannel',
          'clearInterval',
          'clearTimeout',
          'document',
          'crypto',
          'performance',
          'MessageChannel',
          'MutationObserver',
          'queueMicrotask',
          'ReadableStream',
          'Response',
          'setInterval',
          'setTimeout',
          'structuredClone',
        ].map((name) => [name, 'readonly']),
      ),
    },
  },
  // "rooklang/server" runs on servers: Node, Bun, Deno and Workers, which have the Request and
  // Response of the web, and `process` where there is node:http.
  {
    files: ['src/runtime/server.js'],
    languageOptions: {
      globals: Object.fromEntries(
        ['console', 'Headers', 'process', 'Request', 'Response'].map((name) => [name, 'readonly']),
      ),
    },
  },
)
