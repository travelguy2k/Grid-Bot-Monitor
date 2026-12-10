import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'phase0/**', 'apps/desktop/release/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['tools/**/*.mjs', 'packages/*/test/**/*.ts', '**/*.config.{js,ts}'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ['packages/core/src/**/*.ts'],
    rules: {
      // core must stay platform-neutral: no DOM or Node globals
      'no-restricted-globals': ['error', 'window', 'document', 'localStorage', 'process', 'Buffer'],
      'no-restricted-imports': ['error', { patterns: ['node:*', 'fs', 'path', 'crypto'] }],
    },
  },
);
