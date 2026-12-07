import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

const SOURCE = '**/*.{js,jsx,mjs,ts,tsx}';
const TOOLING = '{scripts,e2e,tests,release-smoke}/**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx}';

export default tseslint.config(
  { ignores: ['dist/**', 'src/renderer/public/**'] },
  {
    files: [`src/${SOURCE}`, TOOLING],
    extends: [js.configs.recommended, reactHooks.configs.flat.recommended],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      // Errors, not warnings, so the suppressions file ratchets them too: a
      // warning never fails CI and so never stops growing.
      'react-hooks/exhaustive-deps': 'error',
      'react-hooks/incompatible-library': 'error',
      'react-hooks/unsupported-syntax': 'error',
    },
  },
  {
    files: ['src/**/*.{ts,tsx}', '{scripts,e2e,tests,release-smoke}/**/*.{ts,tsx,cts,mts}'],
    extends: [tseslint.configs.recommended],
  },
  // The launch helpers remove specific variables while copying the rest of an environment.
  {
    files: ['{scripts,e2e,tests,release-smoke}/**/*.{js,cjs,mjs,jsx}'],
    rules: { 'no-unused-vars': ['error', { ignoreRestSiblings: true }] },
  },
  {
    files: ['{scripts,e2e,tests,release-smoke}/**/*.{ts,tsx,cts,mts}'],
    rules: { '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }] },
  },
  {
    files: [`src/renderer/${SOURCE}`],
    ignores: ['src/renderer/vite.config.ts'],
    languageOptions: {
      globals: {
        ...globals.browser,
        // Baked in by Vite (src/renderer/vite.config.ts) and vitest.config.ts.
        __APP_VERSION__: 'readonly',
        __GIT_HASH__: 'readonly',
        __BUILD_TIME__: 'readonly',
        __PLATFORM_UI__: 'readonly',
        __WEB_BUILD__: 'readonly',
      },
    },
  },
  {
    files: [`src/main/${SOURCE}`, 'src/renderer/vite.config.ts', 'src/**/*.test.{js,jsx,ts,tsx}'],
    languageOptions: { globals: globals.node },
  },
  { files: [TOOLING], languageOptions: { globals: globals.node } },
  // Playwright specs use Node in the test and browser globals in page.evaluate.
  // DOM test helpers and browser fixture entrypoints use the same globals.
  {
    files: ['{e2e,tests,release-smoke}/**/*.{js,jsx,ts,tsx}', 'scripts/{macos,windows}-setup-smoke.mjs'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['scripts/**/*.js', '{scripts,e2e,tests,release-smoke}/**/*.{cjs,cts}'],
    languageOptions: { sourceType: 'commonjs' },
  },
);
