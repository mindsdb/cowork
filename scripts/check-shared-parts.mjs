// Shared parts guard: Cowork, Code and Factory draw a pill, a chip, a badge, a
// tag, a button and a text link from one component in
// src/renderer/cowork/components/ui, and the frame of a composer from
// ComposerFrame in components/chat, so a stylesheet must not draw another.
// Outside EXCEPTIONS below, the check fails on a CSS rule that:
//   - gives a box (a border, radius, background, height, padding or font size)
//     to a class whose last name part is pill, chip, badge or tag
//   - gives a color, background, font or text decoration to a class whose last
//     name part is link, or action in Factory's and Code's stylesheets
//   - gives any look (a box, color, shadow, font, text decoration, outline,
//     opacity, filter, case or letter spacing) to a class whose last name part
//     is btn or button in Factory's and Code's stylesheets
//   - gives a border around it, a radius or a shadow to a class whose last name
//     part is composer
//   - changes the look of .btn or .btn-link anywhere but in globals.css
// Layout passes: margin, flex, width, gap, alignment, white space and overflow.
// A modifier belongs to its class: .x-chip--warn is an .x-chip.
//
// The rules for tabs, menus and terminals are ESLint's, in eslint.config.mjs.
// Their exceptions live there. ESLint fails on one whose file no longer has the
// copy, and this script fails on one whose file no longer exists.
//
// Neither check sees:
//   - a pill drawn with Tailwind classes in a className, or in a <style> string
//   - tabs or a menu built with another role, or with none
//   - a role set by a spread, by setAttribute or by an expression
//   - a class whose last name part is not the part itself, such as .x-state,
//     .x-chips, .xChip or .x-chip-sm
//   - a pill, chip, badge or tag drawn only with an outline, a shadow or @apply
//   - a link or action class given only a border, radius, height or padding
//   - a composer's frame on a class with another last name part, such as
//     .x-composer__box, .x-composer-shell or .x-frame, or drawn with only a
//     fill or with one side at a time
//   - a button or link styled by its element (.x button), or by a class with
//     another name, such as .x-undo or .x-toggle
//   - a Button or link given only a line height, a maximum height or a new value
//     for a color token such as --accent
//   - an inline style, or a Tailwind class that sets a look, on a Button or link
//   - a look given to .btn by a rule in globals.css
//   - a second copy inside components/ui
//
// Usage: npm run check:shared-parts   (part of npm run lint)
import { existsSync, globSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';
import { SHARED_PART_EXCEPTIONS } from '../eslint.config.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const COWORK = 'src/renderer/cowork';
const GLOBALS = `${COWORK}/styles/globals.css`;
const ARTIFACTS = `${COWORK}/components/artifact/artifactWorkspace.css`;
const START_BOX = `${COWORK}/factory/start/start-box.css`;
const ASK_CARDS = `${COWORK}/factory/asks/ask-cards.css`;
const AGENTS_LIST = `${COWORK}/factory/agents/agents-list.css`;
const STAGE_ROW = `${COWORK}/factory/inbox/work-item-stage-row.css`;
const WORK_ITEM_PAGE = `${COWORK}/factory/inbox/work-item-page.css`;
const TRAY = `${COWORK}/factory/library/tray.css`;
const WORKSPACE = `${COWORK}/factory/workspace/factory-workspace.css`;

const BOX = /^((border|background|padding)(-.+)?|(min-)?height|(min-)?block-size|font|font-size)$/i;
const LOOK = /^((border|background|padding|font|text-decoration)(-.+)?|(min-)?height|(min-)?block-size|color|box-shadow|text-shadow|opacity|filter|outline(-.+)?|letter-spacing|text-transform|text-underline-.+)$/i;
const TEXT = /^((background|font|text-decoration)(-.+)?|color)$/i;
/* A line on one side is a divider, not a frame. */
const FRAME = /^(border(-(color|style|width))?|border-(.+-)?radius|box-shadow)$/i;

/* Cowork's own btn, button and action classes are window chrome and icon
   controls, so those names mark a copy of Button only in these folders. */
const MODES = [`${COWORK}/factory/`, `${COWORK}/code/`];

/* The last name part that marks a class as a shared part, the component to use
   instead, the declarations that draw a copy, and the folders it is checked in
   when that isn't all of them. A new part is one line here. */
const PARTS = {
  pill: { use: 'Tabs with a TabList variant="pill"', draws: BOX },
  chip: { use: 'Badge with shape="chip"', draws: BOX },
  badge: { use: 'Badge', draws: BOX },
  tag: { use: 'Badge', draws: BOX },
  link: { use: 'Button with variant="link"', draws: TEXT },
  btn: { use: 'Button', draws: LOOK, folders: MODES },
  button: { use: 'Button', draws: LOOK, folders: MODES },
  action: { use: 'Button, or its variant="link" for text,', draws: TEXT, folders: MODES },
  composer: { use: 'ComposerFrame', from: 'components/chat', draws: FRAME },
};

/* The classes Button draws, whose look only globals.css sets. */
const BUTTON_CLASSES = ['btn', 'btn-link'];

/* The exceptions for rules that restyle a Button. Each names its whole
   selector, so another rule on the same surface still fails. */
const restyles = (file, reason, ...selectors) => selectors.map((name) => ({ name, files: [file], reason }));

/* A pseudo-element, whose first four names also take a single colon. */
const PSEUDO_ELEMENT = /::|:(before|after|first-line|first-letter)\b/i;

/* The classes that keep their own look, the stylesheets that give it, and why.
   An entry covers its class, or its whole selector for a rule that restyles a
   Button, in the files it names and nowhere else. */
export const EXCEPTIONS = [
  // Copies of a shared part that still have their own look.
  { name: 'artifact-feedback-badge', files: [ARTIFACTS], reason: "A copy of Badge: the count on a button of the viewer's mode rail." },
  { name: 'app-attention-bell__badge', files: [GLOBALS], reason: "A copy of Badge: the count on Code mode's attention bell." },
  { name: 'usage-gauge__badge', files: [GLOBALS], reason: 'A copy of Badge: the round $ mark on the usage gauge.' },
  { name: 'work-picks-copy-badge', files: [`${COWORK}/factory/workPicks/work-picks.css`], reason: "A copy of Badge: a skill copy's state." },
  { name: 'memory-line__tag', files: [`${COWORK}/views/memory-lines.css`], reason: 'A copy of Badge: "Saved automatically" on a memory line.' },
  { name: 'quick-edit-card-tag', files: [GLOBALS], reason: 'A copy of Badge: "Undone" on a quick edit in the chat.' },
  { name: 'factory-ask__auto-tag', files: [ASK_CARDS], reason: 'A copy of Badge: "Waits on you" on an ask card.' },
  { name: 'factory-answer__chip', files: [ASK_CARDS], reason: "A copy of Badge: the answer an ask got, in the answer's tone." },
  { name: 'library-findings-sync__chip', files: [`${COWORK}/factory/library/findings-sync.css`], reason: "A copy of Badge's chip, with a fill: whether a findings document syncs to Linear." },
  // Controls and labels the shared parts don't draw.
  {
    name: 'meta-pill',
    files: [
      GLOBALS,
      ARTIFACTS,
      ASK_CARDS,
      START_BOX,
      `${COWORK}/factory/harness/harness-menu.css`,
      `${COWORK}/factory/workPicks/work-picks.css`,
    ],
    reason: "A composer's picker: a button that opens a menu, sized by each composer.",
  },
  { name: 'factory-capture__pill', files: [`${COWORK}/factory/capture/capture.css`], reason: "The capture dialog's pickers: buttons that open a menu or the calendar." },
  { name: 'factory-filter-chip', files: [`${COWORK}/factory/parts/parts.css`], reason: 'A filter: segments cut by borders, two of them buttons.' },
  { name: 'factory-wi-repos__chip', files: [`${COWORK}/factory/inbox/start-card-repositories.css`], reason: 'A picked repository with its Remove button.' },
  { name: 'code-reference-chip', files: [`${COWORK}/code/code.css`], reason: "A file in Code mode's prompt with its Remove button." },
  { name: 'attachment-chip', files: [GLOBALS], reason: 'An attachment: a thumbnail, a name and a note on two lines.' },
  { name: 'artifact-ref-pill', files: [GLOBALS], reason: 'A link to an artifact inside a chat message.' },
  { name: 'artifact-address-pill', files: [ARTIFACTS], reason: "The artifact viewer's address bar." },
  { name: 'artifact-quick-edit-queued-tag', files: [ARTIFACTS], reason: 'Plain text with a font size and no box.' },
  { name: 'has-mode-pill', files: [ARTIFACTS], reason: "A state of the viewer's stage, not a pill." },
  { name: 'cw-pill', files: ['src/renderer/computer/computer-widget.css'], reason: "The computer-use widget's bubble: the voice wave and a call's controls." },
  { name: 'doc-chip', files: [`${COWORK}/components/doc/doc.css`], reason: "Inline in a document's text, sized in em and built as an HTML string." },
  { name: 'inline-code-chip', files: [`${COWORK}/components/inline-code.css`], reason: "Inline code in a line of text, on the text's own baseline." },
  // Links and window chrome that Button doesn't draw.
  { name: 'takeover__link', files: [GLOBALS], reason: "A copy of Button's link: the quiet links on the full-window screens, in the same ink as their footer's." },
  { name: 'doc-chart__link', files: [`${COWORK}/components/doc/doc.css`], reason: "A copy of Button's link: a document chart's Show table." },
  { name: 'arc-link', files: ['src/renderer/pages/arcade/arcade.css'], reason: "The arcade look's own link." },
  { name: 'code-source-update__link', files: [`${COWORK}/code/code.css`], reason: 'A whole row that opens a page: a mark, a title and an arrow.' },
  { name: 'code-repository-picker__action', files: [`${COWORK}/code/repository-picker.css`], reason: 'The word Add or Added in a row that is itself the button.' },
  { name: 'factory-group-bar__link', files: [`${COWORK}/factory/parts/parts.css`], reason: "A group's name, in the group bar's own font." },
  { name: 'factory-rail__btn', files: [WORKSPACE], reason: "Window chrome: a row of the rail that this build doesn't have." },
  // A Button whose height or padding a board sets between two sizes.
  ...restyles(`${COWORK}/factory/records/FactoryRecordsPane.css`, 'Delete all records is 30px tall.', '.btn.sm.factory-records__delete'),
  ...restyles(`${COWORK}/factory/standards/FactoryStandardsPane.css`, 'The Standards buttons are 30px tall.', '.btn.sm.factory-standards__button'),
  ...restyles(START_BOX, 'Create and Start are 30px tall, as the picks beside them are.', '.factory-start__foot .btn.factory-start__go'),
  ...restyles(START_BOX, "A hand-off's Not now is 30px tall.", '.btn.sm.factory-start__not-now'),
  ...restyles(ASK_CARDS, "A draft PR card's buttons are 30px tall.", '.factory-ask--draft-pr .btn.sm'),
  ...restyles(WORKSPACE, "The bar's ⋯ is 26px, as Back and Forward beside it are.", '.factory-workspace__view-menu .btn.icon.sm'),
  ...restyles(AGENTS_LIST, "A group's + is 26px, and it has no fill while its menu is open.",
    '.factory-group-bar__action .btn.icon.factory-agents__add',
    '.factory-group-bar__action .btn.icon.factory-agents__add[data-popup-open]:not(:hover)'),
  ...restyles(`${COWORK}/factory/account/sign-in.css`, 'Sign in has 12px at each side and 7px corners.', '.btn.sm.factory-sign-in'),
  ...restyles(`${COWORK}/factory/work/work-settings.css`, 'The folder buttons are 12px text with 8px at each side.', '.btn.sm.factory-work__folder-button'),
  // A Button whose height grows with a long label.
  ...restyles(ASK_CARDS, "An ask's answers wrap, so a button is as tall as its answer.", '.factory-ask__choices .btn', '.factory-ask__permission-choice .btn'),
  ...restyles(TRAY, "A sent thread's buttons wrap in the page's narrow margin.", '.library-send-thread .btn'),
  // A Button an approved design draws its own way.
  ...restyles(STAGE_ROW, "The stage row's kept ask draws small outlined buttons, its primary among them.",
    '.factory-stage-row__answers .factory-ask--kept .btn.sm',
    '.factory-stage-row__answers .factory-ask--kept .btn.sm.primary'),
  ...restyles(STAGE_ROW, "The stage row's Answer is filled while its popover is open.", 'body .factory-stage-row .btn.factory-stage-row__answer[data-popup-open]'),
  ...restyles(`${COWORK}/factory/asks/change-card.css`, "The coordinator's change card draws 30px buttons, with Dismiss outlined.",
    '.factory-change-card .btn', '.factory-change-card .btn.default', '.factory-change-card .btn.primary'),
  ...restyles(ASK_CARDS, "A hand-off's way back is a quiet pair in the body's ink, and Revise is filled while its note is open.",
    '.factory-ask__way-back .btn.subtle',
    '.factory-ask__way-back .btn.subtle:hover',
    '.factory-ask__way-back .btn.subtle.factory-ask__revise[data-popup-open]'),
  ...restyles(ASK_CARDS, "A hand-off's way forward joins the pill before it, so it has no corners on that side.",
    '.factory-ask__way-forward > .btn.primary',
    '.factory-ask__way-forward > .factory-ask__next-picks ~ .btn.primary',
    '.factory-ask__way-forward > .factory-ask__next-picks ~ .btn.primary:hover'),
  ...restyles(ASK_CARDS, "Details' fix for a refusal is outlined in the accent.", '.factory-ask-details__actions .factory-ask-details__fix.btn.default'),
  ...restyles(WORK_ITEM_PAGE, "Run again is a 24px button on a part's line.", '.btn.factory-wi-part__run-again'),
  ...restyles(`${COWORK}/factory/projects/claude-trust.css`, "A picked Don't trust is filled, beside a picked Trust in the primary look.", '.claude-trust-pick .btn.default[aria-pressed="true"]'),
  ...restyles(`${COWORK}/factory/resume/resume-note.css`, "Resume is filled while its note is open, as a menu's trigger is.", '.btn.resume-note__button.resume-note__button[aria-expanded="true"]'),
];

/* The index of the bracket that closes the one at `open`. */
function closing(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    if (text[i] === ')' && (depth -= 1) === 0) return i;
  }
  return text.length;
}

/* The classes of the element a selector styles: `.row .x-chip:hover` styles
   .x-chip, `.x-chip svg` and `.x-chip::before` don't. The options of :is() and
   :where() count; what :not() and :has() name does not. */
function subjectClasses(selector, parentClasses = []) {
  const plain = selector.replace(/\[(?:"[^"]*"|'[^']*'|[^\]"'])*\]/g, '');
  let subject = postcss.list.split(plain, [' ', '\n', '\t', '>', '+', '~']).at(-1) ?? '';
  if (PSEUDO_ELEMENT.test(subject)) return [];
  const classes = [];
  for (let start = subject.indexOf('('); start !== -1; start = subject.indexOf('(')) {
    const end = closing(subject, start);
    const pseudo = subject.slice(0, start).match(/:([\w-]+)$/);
    if (pseudo?.[1] === 'is' || pseudo?.[1] === 'where') {
      for (const option of postcss.list.comma(subject.slice(start + 1, end))) classes.push(...subjectClasses(option, parentClasses));
    }
    subject = subject.slice(0, start) + subject.slice(end + 1);
  }
  if (subject.includes('&')) classes.push(...parentClasses);
  for (const [, name] of subject.matchAll(/\.([\w-]+)/g)) classes.push(name);
  return classes;
}

/* The classes each selector of a rule styles, with its enclosing rules' in place of &. */
function ruleSubjects(rule) {
  let parent = rule.parent;
  while (parent && parent.type !== 'rule') parent = parent.parent;
  const parentClasses = parent ? ruleSubjects(parent).flatMap(({ classes }) => classes) : [];
  return rule.selectors.map((selector) => ({
    selector: selector.replace(/\s+/g, ' '),
    classes: subjectClasses(selector, parentClasses),
  }));
}

/* The shared parts one declaration draws again on an element, by the name an
   exception gives them: a class, or the selector of a rule that restyles a
   Button. */
function drawnParts(file, prop, { selector, classes }) {
  const isButton = classes.some((className) => BUTTON_CLASSES.includes(className));
  const restyled = isButton && file !== GLOBALS && LOOK.test(prop) ? [{ name: selector, part: 'button', restyle: true }] : [];
  const drawn = classes.flatMap((className) => {
    const name = className.replace(/--.*$/, '');
    const part = name.split(/[-_]+/).at(-1).toLowerCase();
    if (!Object.hasOwn(PARTS, part) || !PARTS[part].draws.test(prop)) return [];
    // A rule for a Button is judged whole, above, and not by the caller's class in it.
    if (isButton && PARTS[part].draws !== BOX) return [];
    if (PARTS[part].folders && !PARTS[part].folders.some((folder) => file.startsWith(folder))) return [];
    return [{ name, part }];
  });
  return [...restyled, ...drawn];
}

/* Each shared part a stylesheet draws again, once per class or selector. */
export function findCopies(file, css) {
  const copies = new Map();
  postcss.parse(css, { from: file }).walkDecls((decl) => {
    let rule = decl.parent;
    while (rule && rule.type !== 'rule') rule = rule.parent;
    if (!rule) return;
    for (const drawn of ruleSubjects(rule).flatMap((subject) => drawnParts(file, decl.prop, subject))) {
      if (!copies.has(drawn.name)) copies.set(drawn.name, { file, line: rule.source.start.line, ...drawn });
    }
  });
  return [...copies.values()];
}

/* Every copy with no exception, and every exception with no copy. */
export function checkCopies(copies, exceptions) {
  const covered = (copy) => exceptions.some(({ name, files }) => name === copy.name && files.includes(copy.file));
  const drawn = (name, file) => copies.some((copy) => copy.name === name && copy.file === file);
  return [
    ...copies.filter((copy) => !covered(copy)).map(({ file, line, name, part, restyle }) => {
      const problem = restyle
        ? `"${name}" changes the look of a Button. Pick a variant and a size, and leave the caller only layout.`
        : `.${name} draws a shared part again. Use ${PARTS[part].use} from ${PARTS[part].from ?? 'components/ui'}.`;
      return `${file}:${line}: ${problem} If it needs its own look, name it with a reason in EXCEPTIONS in scripts/check-shared-parts.mjs.`;
    }),
    ...exceptions.flatMap(({ name, files }) => files.filter((file) => !drawn(name, file)).map((file) =>
      `${file}: no longer gives ${name.includes('.') ? `"${name}"` : `.${name}`} its own look. Remove it from EXCEPTIONS in scripts/check-shared-parts.mjs.`)),
  ];
}

/* ESLint never visits a file that is gone, so its exceptions are checked here. */
export function checkFilesExist(exceptions, exists) {
  return exceptions.flatMap(({ copy, files }) => files.filter((file) => !exists(file)).map((file) =>
    `${file}: no longer exists. Remove its ${copy} from SHARED_PART_EXCEPTIONS in eslint.config.mjs.`));
}

function main() {
  const copies = globSync('src/renderer/**/*.css', { cwd: ROOT }).sort().flatMap((path) => {
    const file = path.replaceAll('\\', '/');
    return findCopies(file, readFileSync(join(ROOT, path), 'utf8'));
  });
  const problems = [
    ...checkCopies(copies, EXCEPTIONS),
    ...checkFilesExist(SHARED_PART_EXCEPTIONS, (file) => existsSync(join(ROOT, file))),
  ];
  if (problems.length > 0) {
    console.error(`✗ shared parts:\n\n${problems.map((problem) => `  ${problem}`).join('\n')}`);
    process.exit(1);
  }
  console.log('✓ shared parts: no new pill, chip, badge, tag, button, link or composer frame in the renderer CSS, and every exception still holds');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
