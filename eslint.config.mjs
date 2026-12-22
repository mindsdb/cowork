import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

const SOURCE = '**/*.{js,jsx,mjs,ts,tsx}';
/* The tooling folders. package.json's lint:tooling script passes the same
   folders to ESLint, so change both together. */
const TOOLING_DIRS = '{scripts,e2e,tests,release-smoke}';
const TOOLING = `${TOOLING_DIRS}/**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx}`;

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
      // Best-effort calls (focus, cleanup, optional bridges) are caught on
      // purpose; an empty catch says so as plainly as a comment would.
      'no-empty': ['error', { allowEmptyCatch: true }],
      // `const { omitted, ...rest } = props` is how a prop is left out of a spread.
      'no-unused-vars': ['error', { ignoreRestSiblings: true }],
      // Quoted JSX attributes keep backslashes, so a literal \n breaks the adjacent class.
      'no-restricted-syntax': ['error', {
        selector: String.raw`JSXAttribute[name.name=/^(className|class)$/] > Literal[value=/\\n/]`,
        message: 'Use a space or a real line break between CSS classes.',
      }],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}', `${TOOLING_DIRS}/**/*.{ts,tsx,cts,mts}`],
    extends: [tseslint.configs.recommended],
    rules: { '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }] },
  },
  {
    files: ['src/**/*.test.{js,jsx,ts,tsx}'],
    // Mocks and fixtures are typed loosely on purpose.
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
  {
    files: ['src/renderer/cowork/api.d.ts'],
    // Most of api.js hands back the server's JSON as it came, and nothing types
    // those responses yet. `any` says so; the other declaration files keep the rule.
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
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
    files: ['scripts/**/*.js', `${TOOLING_DIRS}/**/*.{cjs,cts}`],
    languageOptions: { sourceType: 'commonjs' },
  },
);
