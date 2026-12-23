// Shared parts guard: Cowork and Factory draw a pill, a chip, a badge and a
// tag from one component in src/renderer/cowork/components/ui, so a stylesheet
// must not draw another. The check fails on a CSS rule that gives a box (a
// border, radius, background, height, padding or font size) to a class whose
// last name part is one of PARTS, outside EXCEPTIONS below. A modifier belongs
// to its class: .x-chip--warn is an .x-chip.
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
//   - a box drawn only with an outline, a shadow or @apply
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

/* The last name part that marks a class as a shared part, and the component
   to use instead. A new part is one line here. */
const PARTS = {
  pill: 'Tabs with a TabList variant="pill"',
  chip: 'Badge with shape="chip"',
  badge: 'Badge',
  tag: 'Badge',
};

const BOX = /^((border|background|padding)(-.+)?|(min-)?height|(min-)?block-size|font|font-size)$/i;

/* A pseudo-element, whose first four names also take a single colon. */
const PSEUDO_ELEMENT = /::|:(before|after|first-line|first-letter)\b/i;

/* The classes that keep their own box, the stylesheets that give it, and why.
   An entry covers its class in the files it names and nowhere else. */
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
      `${COWORK}/factory/coordinator/coordinator-panel.css`,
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

function ruleClasses(rule) {
  let parent = rule.parent;
  while (parent && parent.type !== 'rule') parent = parent.parent;
  const parentClasses = parent ? ruleClasses(parent) : [];
  return rule.selectors.flatMap((selector) => subjectClasses(selector, parentClasses));
}

/* Each shared part a stylesheet gives a box to, once per class. */
export function findCopies(file, css) {
  const copies = new Map();
  postcss.parse(css, { from: file }).walkDecls(BOX, (decl) => {
    let rule = decl.parent;
    while (rule && rule.type !== 'rule') rule = rule.parent;
    if (!rule) return;
    for (const className of ruleClasses(rule)) {
      const name = className.replace(/--.*$/, '');
      const part = name.split(/[-_]+/).at(-1).toLowerCase();
      if (Object.hasOwn(PARTS, part) && !copies.has(name)) copies.set(name, { file, line: rule.source.start.line, name, part });
    }
  });
  return [...copies.values()];
}

/* Every copy with no exception, and every exception with no copy. */
export function checkCopies(copies, exceptions) {
  const covered = (copy) => exceptions.some(({ name, files }) => name === copy.name && files.includes(copy.file));
  const drawn = (name, file) => copies.some((copy) => copy.name === name && copy.file === file);
  return [
    ...copies.filter((copy) => !covered(copy)).map(({ file, line, name, part }) =>
      `${file}:${line}: .${name} draws a shared part again. Use ${PARTS[part]} from components/ui. If it needs its own box, name it with a reason in EXCEPTIONS in scripts/check-shared-parts.mjs.`),
    ...exceptions.flatMap(({ name, files }) => files.filter((file) => !drawn(name, file)).map((file) =>
      `${file}: no longer gives .${name} a box. Remove it from EXCEPTIONS in scripts/check-shared-parts.mjs.`)),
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
  console.log('✓ shared parts: no new pill, chip, badge or tag in the renderer CSS, and every exception still holds');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
