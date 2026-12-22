import js from '@eslint/js';
import tseslint from 'typescript-eslint';

// `npm run lint` goes in two halves: the types of the page and of AWS together ran Node out of memory.
export default tseslint.config(
  { ignores: ['node_modules', 'cdk.out*', 'coverage', 'spikes', '.superpowers', '.local', 'web/dist'] },
  js.configs.recommended,
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { projectService: true } },
    rules: { '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }] },
  },
  {
    // The page has its own TypeScript settings, with the browser in them; its tests share them.
    files: ['web/**/*.ts', 'test/web/**/*.ts'],
    languageOptions: { parserOptions: { projectService: false, project: 'web/tsconfig.json', tsconfigRootDir: import.meta.dirname } },
  },
  {
    // The browser tests are half Node, half page.
    files: ['e2e/**/*.ts', 'playwright.config.ts'],
    languageOptions: { parserOptions: { projectService: false, project: 'e2e/tsconfig.json', tsconfigRootDir: import.meta.dirname } },
  },
  {
    files: ['web/public/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: { window: 'readonly', document: 'readonly', Worker: 'readonly', AbortSignal: 'readonly', localStorage: 'readonly' },
    },
  },
  {
    // Tests build deliberately broken API payloads, which is what `any` is for.
    files: ['test/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/require-await': 'off',
    },
  },
);
