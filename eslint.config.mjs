import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';
import { relative, sep } from 'node:path';

const SOURCE = '**/*.{js,jsx,mjs,ts,tsx}';
/* The tooling folders. package.json's lint:tooling script passes the same
   folders to ESLint, so change both together. */
const TOOLING_DIRS = '{scripts,e2e,tests,release-smoke}';
const TOOLING = `${TOOLING_DIRS}/**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx}`;

const COWORK = 'src/renderer/cowork';

/* The shared parts Cowork and Factory draw from one component. `owns` says
   whether a copy is this part's, `home` is the only folder that may hold it,
   and `use` names the component to pick instead. A copy is written as the
   import or the role it is: '@base-ui/react/menu', 'role="menu"'. */
const UI_COMPONENTS = {
  '@base-ui/react/button': 'Button',
  '@base-ui/react/tabs': 'Tabs',
  'role="tablist"': 'Tabs',
  '@base-ui/react/menu': 'Menu',
  'role="menu"': 'Menu',
  '@base-ui/react/toggle': 'ToggleGroup',
  '@base-ui/react/toggle-group': 'ToggleGroup',
  '@base-ui/react/tooltip': 'Tooltip',
  '@base-ui/react/collapsible': 'Collapsible',
  '@base-ui/react/dialog': 'Modal',
  '@base-ui/react/toast': 'Toast',
};
const SHARED_PARTS = [
  {
    owns: (copy) => /^@base-ui\/react(\/|$)/.test(copy) || copy === 'role="tablist"' || copy === 'role="menu"',
    home: `${COWORK}/components/ui/`,
    use: (copy) => UI_COMPONENTS[copy] ? `${UI_COMPONENTS[copy]} from components/ui` : 'a component in components/ui (its README lists them)',
  },
  {
    // Its files too, such as @xterm/xterm/lib/xterm.js, but not its stylesheet.
    owns: (copy) => /^@xterm\/xterm(\/(?!css\/)|$)/.test(copy),
    typesPass: true,
    home: `${COWORK}/terminal/`,
    use: () => 'TerminalView from terminal/',
  },
];

/* The files that draw a part themselves, and why. Each entry excepts one copy
   in the files it names and nothing else. A file that no longer has the copy
   fails the lint, and scripts/check-shared-parts.mjs fails on a file that no
   longer exists, so remove the entry with the copy. */
export const SHARED_PART_EXCEPTIONS = [
  {
    copy: 'role="tablist"',
    reason: 'Its tabs close, rename or reorder, which Tabs does not do.',
    files: [
      `${COWORK}/code/TaskTerminal.tsx`,
      `${COWORK}/components/doc/DocTabs.jsx`,
      `${COWORK}/factory/workspace/WorkItemTabStrip.tsx`,
    ],
  },
  {
    copy: 'role="tablist"',
    reason: 'A copy of Tabs: the Before and After panes on a narrow screen.',
    files: [`${COWORK}/components/artifact/workspace/ArtifactHtmlComparison.jsx`],
  },
  {
    copy: 'role="tablist"',
    reason: 'A copy of ToggleGroup: the agent a channel uses.',
    files: [`${COWORK}/views/ChannelsView.jsx`],
  },
  {
    copy: 'role="menu"',
    reason: "The phone's floating action button opens its menu in place, with its own motion.",
    files: [`${COWORK}/components/MobileShell.jsx`],
  },
  {
    copy: '@base-ui/react/popover',
    reason: 'A popover with its own content; components/ui has no Popover.',
    files: [
      `${COWORK}/components/ModelSelect.jsx`,
      `${COWORK}/components/NoticeBell.jsx`,
      `${COWORK}/components/RailRecentTasks.jsx`,
      `${COWORK}/components/SkillDetail.jsx`,
      `${COWORK}/components/artifact/ArtifactAddressPill.jsx`,
      `${COWORK}/components/artifact/PreviewErrorsButton.jsx`,
      `${COWORK}/components/markdown/CitationChip.jsx`,
      `${COWORK}/components/markdown/FigureMark.jsx`,
      `${COWORK}/components/onboarding/FirstArtifactTip.tsx`,
      `${COWORK}/components/usage/UsageGauge.jsx`,
      `${COWORK}/factory/agent/InfoLinePicks.tsx`,
      `${COWORK}/factory/asks/SignOffControls.tsx`,
      `${COWORK}/factory/inbox/StartCardRepositories.tsx`,
      `${COWORK}/factory/inbox/WorkItemProperties.tsx`,
      `${COWORK}/factory/inbox/WorkItemStageRow.tsx`,
      `${COWORK}/factory/parts/FilterMenu.tsx`,
      `${COWORK}/factory/subSessions/NewSessionBox.tsx`,
      `${COWORK}/factory/resume/ResumeNotePopover.tsx`,
    ],
  },
  {
    copy: '@base-ui/react/tooltip',
    reason: "Opens the shared tooltip's bubble from the trigger's own state, for a trigger a screen draws by the hundred.",
    files: [
      `${COWORK}/components/markdown/FigureMark.jsx`,
      `${COWORK}/factory/library/LinearSyncChip.tsx`,
    ],
  },
  {
    copy: '@base-ui/react/toggle',
    reason: 'Several weekdays can be on at once, and ToggleGroup picks one value.',
    files: [`${COWORK}/components/schedule/ScheduleTaskModal.jsx`],
  },
  {
    copy: '@base-ui/react/toggle',
    reason: "The comments panel's filter has its own look.",
    files: [`${COWORK}/components/artifact/comments/CommentsPanel.jsx`],
  },
  {
    copy: '@base-ui/react/toggle-group',
    reason: "The comments panel's filter has its own look.",
    files: [`${COWORK}/components/artifact/comments/CommentsPanel.jsx`],
  },
  {
    copy: '@base-ui/react/toggle',
    reason: "A video's segment controls have their own look: the quick edit bar's scope and the clip dialog's source and mode.",
    files: [
      `${COWORK}/components/artifact/quickEdit/QuickEditBar.jsx`,
      `${COWORK}/components/artifact/video/ClipDialog.jsx`,
    ],
  },
  {
    copy: '@base-ui/react/toggle-group',
    reason: "A video's segment controls have their own look: the quick edit bar's scope and the clip dialog's source and mode.",
    files: [
      `${COWORK}/components/artifact/quickEdit/QuickEditBar.jsx`,
      `${COWORK}/components/artifact/video/ClipDialog.jsx`,
    ],
  },
  {
    copy: '@base-ui/react/toolbar',
    reason: "The artifact viewer's floating mode switch; components/ui has no Toolbar.",
    files: [`${COWORK}/components/artifact/ModeSwitch.jsx`],
  },
  {
    copy: '@base-ui/react/collapsible',
    reason: 'The plan card is a bordered card that opens, not a titled section.',
    files: [`${COWORK}/views/ChatView.jsx`],
  },
  {
    copy: '@base-ui/react/dialog',
    reason: "Names the text of a shared Modal as the dialog's description.",
    files: [`${COWORK}/factory/library/FactoryLibrary.tsx`],
  },
  {
    copy: '@base-ui/react/toast',
    reason: "Draws the shared toast queue in Factory's tab strip.",
    files: [`${COWORK}/factory/workspace/FactoryWorkspace.tsx`],
  },
  {
    copy: '@xterm/xterm',
    reason: 'The terminal of a saved Claude Code task, which attaches to its own process.',
    files: [`${COWORK}/components/CodingTerminal.jsx`],
  },
];

/* The text of 'x', "x", `x`, {'x'} and {`x`}; undefined for anything built. */
function literalText(node) {
  if (node?.type === 'JSXExpressionContainer') return literalText(node.expression);
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return node?.type === 'Literal' ? node.value : undefined;
}

function isTypeOnly(node) {
  return node.importKind === 'type' || node.exportKind === 'type'
    || (node.specifiers?.length > 0 && node.specifiers.every((specifier) => (specifier.importKind ?? specifier.exportKind) === 'type'));
}

/* One rule, not no-restricted-imports beside no-restricted-syntax: a later
   config block replaces a built-in rule's whole list for the same file, so an
   exception for one part would lift the others. The exceptions arrive as the
   rule's options, which puts them in the key of ESLint's cache. SHARED_PARTS
   and the rule's code are not in it, so after a change to either, delete
   node_modules/.cache/eslint-src before `npm run lint:src`. */
const oneCopy = {
  meta: {
    type: 'problem',
    schema: [{
      type: 'array',
      items: {
        type: 'object',
        required: ['copy', 'reason', 'files'],
        additionalProperties: false,
        properties: {
          copy: { type: 'string', minLength: 1 },
          reason: { type: 'string', minLength: 1 },
          files: { type: 'array', minItems: 1, items: { type: 'string' } },
        },
      },
    }],
    messages: {
      copy: '{{copy}} draws a shared part again. Use {{use}}. If this file needs its own, name it with a reason in SHARED_PART_EXCEPTIONS in eslint.config.mjs.',
      stale: 'This file no longer has {{copy}}. Remove it from SHARED_PART_EXCEPTIONS in eslint.config.mjs.',
    },
  },
  create(context) {
    const file = relative(import.meta.dirname, context.filename).split(sep).join('/');
    const excepted = context.options[0].filter((entry) => entry.files.includes(file)).map((entry) => entry.copy);
    const found = new Set();
    const check = (node, copy, typeOnly = false) => {
      const part = SHARED_PARTS.find(({ owns }) => owns(copy));
      if (!part || file.startsWith(part.home) || (typeOnly && part.typesPass)) return;
      found.add(copy);
      if (!excepted.includes(copy)) context.report({ node, messageId: 'copy', data: { copy, use: part.use(copy) } });
    };
    const checkModule = (node) => {
      const name = literalText(node.source);
      if (typeof name === 'string') check(node, name, isTypeOnly(node));
    };
    return {
      ImportDeclaration: checkModule,
      ImportExpression: checkModule,
      ExportNamedDeclaration: checkModule,
      ExportAllDeclaration: checkModule,
      JSXAttribute(node) {
        if (node.name.name === 'role') check(node, `role="${literalText(node.value)}"`);
      },
      'Program:exit'(node) {
        for (const copy of excepted) {
          if (!found.has(copy)) context.report({ node, messageId: 'stale', data: { copy } });
        }
      },
    };
  },
};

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
    files: [`src/renderer/${SOURCE}`],
    ignores: ['src/**/*.test.{js,jsx,ts,tsx}'],
    plugins: { 'shared-parts': { rules: { 'one-copy': oneCopy } } },
    rules: { 'shared-parts/one-copy': ['error', SHARED_PART_EXCEPTIONS] },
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
