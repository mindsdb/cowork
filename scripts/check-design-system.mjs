// Design-system ratchet. Counts values and controls that bypass the design
// system (tokens in styles/globals.css + tailwind.config.js, primitives in
// components/ui/) per file and per rule, and fails when any file's count
// rises above scripts/design-system-baseline.json. A new file starts at 0.
//
// Existing drift is absorbed by the baseline, so the check blocks only new
// drift. When a change removes some, prune the baseline:
//
//     npm run check:design-system -- --update
//
// --update refuses to raise any rule's total. Within that, it moves counts
// between files, so a rename or a split passes once the baseline is
// updated. A line that is genuinely right as written (a native file input, a
// brand colour) can opt out with a `ds-ignore` comment on that line.
//
// Out of scope: components/ui/ (the primitives define the look), tests and
// fixtures, the arcade onboarding pages (their own visual language), and
// public/ (static pages outside the app).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { grid } from './design-system-grid.mjs';

const ROOT = 'src/renderer';
const BASELINE_PATH = 'scripts/design-system-baseline.json';
const CODE = new Set(['.js', '.jsx', '.ts', '.tsx']);
const FIXTURE = /^src\/renderer\/visual-fixtures\//;
const SKIP = [
  FIXTURE,
  /\/components\/ui\//,
  /\/pages\/arcade\//,
  /^src\/renderer\/public\//,
  /\.(test|spec)\.[jt]sx?$/,
  /\.d\.ts$/,
  /\/__(fixtures|mocks)__\//,
];
const IGNORE = 'ds-ignore';
// A line that is only a comment describes markup rather than rendering it.
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*|\{\s*\/\*)/;

// Tailwind utilities that take spacing values.
const SPACING_UTIL = '(?:-?(?:p|px|py|pt|pr|pb|pl|ps|pe|m|mx|my|mt|mr|mb|ml|ms|me|inset|inset-x|inset-y|top|right|bottom|left)|gap|gap-x|gap-y|space-x|space-y)';
const count = (re) => (line) => (line.match(re) || []).length;

// Native pickers and hidden inputs have no styled counterpart in components/ui.
const NATIVE_INPUT = /\btype=["'{]*(?:file|color|date|hidden|range)\b/;

// Counts <input> tags on this line, reading on to the tag's end (attributes
// often sit on the following lines) to leave native pickers out.
function rawInputs(line, lines, i) {
  let n = 0;
  for (const m of line.matchAll(/<input\b/g)) {
    let tag = line.slice(m.index);
    for (let j = i + 1; !tag.includes('/>') && j < lines.length && j < i + 20; j++) tag += `\n${lines[j]}`;
    if (!NATIVE_INPUT.test(tag.slice(0, tag.indexOf('/>') + 1 || undefined))) n++;
  }
  return n;
}

// Remove only fallback literals. A second raw value on the line still counts.
function withoutColorFallbacks(line) {
  return line
    .replace(/var\(\s*--[\w-]+\s*,\s*#[\da-f]{3,8}\s*\)/gi, '')
    .replace(/\b(?:token|get|colorOf|themeColor)\(\s*(?:\w+\s*,\s*)?['"]--[\w-]+['"]\s*,\s*['"]#[\da-f]{3,8}['"]\s*\)/gi, '');
}

function rawRadius(line) {
  const values = line
    .replace(/calc\(\s*var\(--r[\w-]*\)\s*-\s*\d+px\s*\)/g, '')
    .replace(/var\(\s*--[\w-]+\s*,\s*\d+px\s*\)/g, '');
  return /\bborder(?:-[a-z]+)*-radius\s*:[^;}]*\b[1-9]\d*px/.test(values) ? 1 : 0;
}

// Keep unsupported numeric utilities from silently losing their CSS. Dimensions
// and absolute offsets are separate from layout gaps and padding.
function offGridSpacing(line) {
  const classes = /(?:^|[\s"'`:!])-?(?:[pm][xytrblse]?|gap(?:-[xy])?|space-[xy])-(\d+(?:\.\d+)?)(?![\w.-])/g;
  let n = 0;
  for (const match of line.matchAll(classes)) if (!Object.hasOwn(grid, match[1])) n++;
  return n;
}

const CODE_RULES = [
  {
    id: 'off-grid-spacing',
    match: offGridSpacing,
    hint: 'Use a supported spacing step from the grid in tailwind.config.js.',
  },
  {
    id: 'arbitrary-text-size',
    match: count(/\btext-\[\d+(?:\.\d+)?(?:px|rem)\]/g),
    hint: 'Use a type token (text-2xs … text-3xl, or text-13) instead of text-[Npx].',
  },
  {
    id: 'arbitrary-spacing',
    match: count(new RegExp(`(?:^|[\\s"'\`:])${SPACING_UTIL}-\\[-?\\d+(?:\\.\\d+)?(?:px|rem)\\]`, 'g')),
    hint: 'Use a spacing token (0.5 through 3 in half steps, then 4, 5, 6, 8, 10, 12, 16) instead of an arbitrary value.',
  },
  {
    id: 'arbitrary-radius',
    match: count(/\brounded(?:-[trblse]{1,2})?-\[\d+(?:\.\d+)?(?:px|rem)\]/g),
    hint: 'Use a radius token (rounded-sm … rounded-3xl, rounded-full, rounded-card) instead of rounded-[Npx].',
  },
  {
    id: 'arbitrary-leading',
    match: count(/\bleading-(?:\[[^\]]+\]|\d+(?:\.\d+)?\b)/g),
    hint: 'Use leading-none, leading-tight, leading-snug, leading-normal or leading-relaxed.',
  },
  {
    id: 'inline-font-size',
    match: (line) => (/\bfontSize\s*:\s*['"`]?\d/.test(line) ? 1 : 0),
    hint: 'Use a text-* class or var(--text-*) instead of a raw fontSize.',
  },
  {
    id: 'inline-px',
    // Embedded previews scale with the container. Remove only those lengths
    // so a raw pixel value in the same declaration is still checked.
    match: (line) => {
      const values = line.replace(/(?:\d*\.)?\d+cq(?:w|h|i|b|min|max)\b/gi, '');
      return /(?:^|[^\w-])(?:padding|margin|gap|borderRadius)(?:[A-Z][a-zA-Z]*)?\s*:(?!\s*['"`]?0\s*['"`]?\s*(?:[,};]|$))\s*['"`]?[^'"`,};]*\d/.test(values) &&
        !/var\(--/.test(line)
        ? 1
        : 0;
    },
    hint: 'Use a spacing or radius class, or var(--space-*) / var(--r-*), instead of raw px in a style object.',
  },
  {
    id: 'inline-shadow',
    match: (line) => (/\bboxShadow\s*:(?!\s*['"]none['"])\s*['"`]/.test(line) && !/var\(--/.test(line) ? 1 : 0),
    hint: 'Use a shadow token (shadow-sh-1 … shadow-sh-3, shadow-card, or var(--sh-*)).',
  },
  {
    id: 'hardcoded-color',
    // A hex literal next to a colour property. SVG paint attributes are
    // exempt: icon and logo art has intrinsic colour.
    match: (line) =>
      /#[0-9a-fA-F]{3,8}\b/.test(withoutColorFallbacks(line)) &&
      /(color|background|border|shadow|outline)/i.test(line) &&
      !/(fill|stroke|stop-?color)\s*=/i.test(line)
        ? 1
        : 0,
    hint: 'Use a colour token (a Tailwind colour alias or var(--…)) instead of a hex value.',
  },
  { id: 'raw-button', match: count(/<button\b/g), hint: 'Use <Button> or <IconButton> from components/ui.' },
  { id: 'raw-input', match: rawInputs, hint: 'Use <Input>, <Checkbox> or <RadioGroup> from components/ui.' },
  { id: 'raw-textarea', match: count(/<textarea\b/g), hint: 'Use <Textarea> from components/ui.' },
  { id: 'raw-select', match: count(/<select\b/g), hint: 'Use <Select> from components/ui.' },
  {
    id: 'handrolled-dialog',
    match: (line) => (/(?<!\[)role=["'{]?["']?dialog/.test(line) || /\baria-modal\b/.test(line) ? 1 : 0),
    hint: 'Use <Modal> from components/ui instead of a hand-rolled role="dialog" overlay.',
  },
  {
    id: 'handrolled-menu',
    match: (line) => (/(?<!\[)role=["'{]?["']?(menu|listbox)["']/.test(line) ? 1 : 0),
    hint: 'Use <Menu>, <Select> or <Combobox> from components/ui instead of a hand-rolled menu or listbox.',
  },
];

const CSS_RULES = [
  {
    id: 'css-font-size',
    match: (line) => (/\bfont-size\s*:\s*\d/.test(line) ? 1 : 0),
    hint: 'Use var(--text-*) instead of a raw font-size.',
  },
  {
    id: 'css-spacing-px',
    match: (line) => (/(?<!overflow-clip-)\b(?:padding|margin|gap|row-gap|column-gap)(?:-[a-z]+)?\s*:[^;]*\b[1-9]\d*(?:\.\d+)?px/.test(line) && !/var\(--space/.test(line) ? 1 : 0),
    hint: 'Use var(--space-*) instead of raw px spacing.',
  },
  {
    id: 'css-radius-px',
    match: rawRadius,
    hint: 'Use var(--r-*) instead of a raw px radius.',
  },
];

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.posix.join(dir, entry.name);
    if (SKIP.some((re) => re.test(p))) continue;
    if (entry.isDirectory()) walk(p, files);
    else if (CODE.has(path.extname(p)) || p.endsWith('.css')) files.push(p);
  }
  return files;
}

// Adds one file's counts into `out`: { [rule]: { [file]: count } }.
export function countFile(file, text, out = {}) {
  const rules = file.endsWith('.css') ? CSS_RULES : CODE_RULES;
  if (FIXTURE.test(file)) return out;
  // Preserve line boundaries and code following JSX comments. An explicit
  // ignore before a static template covers its contents, never interpolations.
  const blank = (value) => value.replace(/[^\n]/g, ' ');
  const lines = text
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, (comment) => comment.includes(IGNORE) ? comment : blank(comment))
    .replace(/\/\* ds-ignore:[^*\n]+\*\/\s*`[^`$]*`/g, blank)
    .split('\n');
  for (const [i, line] of lines.entries()) {
    if (line.includes(IGNORE) || COMMENT_LINE.test(line)) continue;
    for (const rule of rules) {
      const n = rule.match(line, lines, i);
      if (!n) continue;
      out[rule.id] ??= {};
      out[rule.id][file] = (out[rule.id][file] ?? 0) + n;
    }
  }
  return out;
}

const total = (byFile) => Object.values(byFile ?? {}).reduce((a, n) => a + n, 0);

// Per-file rises fail the check. --update may still go ahead when no rule's
// total rose, which is what a rename or a split looks like.
export function compare(current, baseline) {
  const rises = [];
  let dropped = false;
  let net = 0;
  let canUpdate = true;
  for (const rule of [...CODE_RULES, ...CSS_RULES]) {
    const now = current[rule.id] ?? {};
    const was = baseline[rule.id] ?? {};
    for (const [file, n] of Object.entries(now)) {
      if (n > (was[file] ?? 0)) rises.push({ rule, file, n, limit: was[file] ?? 0 });
    }
    for (const [file, n] of Object.entries(was)) if ((now[file] ?? 0) < n) dropped = true;
    net += total(was) - total(now);
    if (total(now) > total(was)) canUpdate = false;
  }
  return { rises, dropped, net, canUpdate };
}

function scan() {
  const out = {};
  for (const file of walk(ROOT).sort()) countFile(file, fs.readFileSync(file, 'utf8'), out);
  // Sorted keys so the baseline diffs cleanly.
  return Object.fromEntries(Object.keys(out).sort().map((id) => [id, out[id]]));
}

function main() {
  const current = scan();
  const update = process.argv.includes('--update');
  const baseline = fs.existsSync(BASELINE_PATH) ? JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8')) : null;
  const write = () => fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(current, null, 2)}\n`);

  if (!baseline) {
    if (update) return write();
    console.error(`No baseline at ${BASELINE_PATH}. Create it with: npm run check:design-system -- --update`);
    process.exit(1);
  }

  const { rises, dropped, net, canUpdate } = compare(current, baseline);
  if (update && canUpdate) {
    write();
    console.log(`Baseline updated; ${net} fewer than before.`);
    return;
  }
  if (rises.length) {
    console.error('Design-system check: new drift (a count rose above the baseline).\n');
    for (const { rule, file, n, limit } of rises) {
      console.error(`  ${file}  ${rule.id}: ${limit} → ${n}`);
      console.error(`    ${rule.hint}`);
    }
    console.error('\nIf a line is genuinely right as written, add a ds-ignore comment to it.');
    if (update) console.error("--update never raises a rule's total, so the baseline was not changed.");
    process.exit(1);
  }
  console.log(
    dropped
      ? 'Design-system check passed, and some counts dropped. Lock them in: npm run check:design-system -- --update'
      : 'Design-system check passed.',
  );
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
