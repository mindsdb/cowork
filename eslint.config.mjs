import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

const SOURCE = '**/*.{js,jsx,mjs,ts,tsx}';

export default tseslint.config(
  { ignores: ['dist/**', 'src/renderer/public/**'] },
  {
    files: [`src/${SOURCE}`],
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
  { files: [`src/**/*.{ts,tsx}`], extends: [tseslint.configs.recommended] },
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
);
