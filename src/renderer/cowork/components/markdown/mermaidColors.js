// The colours a diagram gets beyond the app's own: Mermaid's palettes, and the
// colour names a doc's source can use as a class (`A:::green`).
//
// A doc's page does the same (cowork-server, cowork/docs/diagram.py), and
// __fixtures__/docs-diagram/contract.json pins both.

import { MERMAID_LIMITS } from './utils';

/** Mermaid's ids of the diagrams whose `classDef` takes a fill. */
export const CLASSDEF_TYPES = [
  'flowchart', 'flowchart-v2', 'flowchart-elk', 'swimlane', 'state', 'stateDiagram', 'class',
  'classDiagram', 'er', 'requirement', 'block', 'treemap',
];

const numbered = (count, name, value, from = 0) => (
  Object.fromEntries(Array.from({ length: count }, (_, i) => [`${name}${i + from}`, value(i % 8)])));

/** Theme variables for the diagrams that colour their parts one by one. */
export function mermaidPalette(theme) {
  const { full, box, soft } = theme.palette;
  const axis = (name) => ({
    [`${name}TitleColor`]: theme.ink2, [`${name}LabelColor`]: theme.ink2,
    [`${name}TickColor`]: theme.ink3, [`${name}LineColor`]: theme.ink3,
  });
  return {
    ...numbered(12, 'pie', (i) => box[i], 1),
    ...numbered(12, 'cScale', (i) => box[i]),
    ...numbered(12, 'cScaleLabel', () => theme.ink),
    ...numbered(12, 'cScaleInv', () => theme.ink3),
    ...numbered(8, 'git', (i) => box[i]),
    ...numbered(8, 'gitBranchLabel', () => theme.ink),
    ...numbered(8, 'fillType', (i) => soft[i]),
    pieOpacity: '1',
    pieStrokeColor: theme.surface,
    pieOuterStrokeColor: theme.surface,
    pieSectionTextColor: theme.ink,
    pieLegendTextColor: theme.ink2,
    pieTitleTextColor: theme.ink2,
    taskBkgColor: theme.surface,
    taskBorderColor: theme.accent,
    taskTextColor: theme.ink,
    taskTextDarkColor: theme.ink,
    taskTextLightColor: theme.ink,
    taskTextOutsideColor: theme.ink2,
    doneTaskBkgColor: theme.surface2,
    doneTaskBorderColor: theme.ink3,
    activeTaskBkgColor: box[0],
    activeTaskBorderColor: full[0],
    critBkgColor: box[7],
    critBorderColor: full[7],
    gridColor: theme.line,
    // Every key of Mermaid's base theme: one left out gets a fixed dark colour.
    xyChart: {
      backgroundColor: theme.surface2,
      titleColor: theme.ink,
      dataLabelColor: theme.ink,
      legendTextColor: theme.ink2,
      ...axis('xAxis'),
      ...axis('yAxis'),
      plotColorPalette: full.join(', '),
    },
  };
}

// Where a source holds settings: its front matter and its `%%{init: …}%%` lines.
const SETTINGS = /^\s*---[\s\S]*?\n\s*---|%%\{[\s\S]*?\}%%/g;

/** Whether a source chooses its own Mermaid theme, from which Mermaid derives its palettes. */
export const setsOwnTheme = (source) => (
  (source.match(SETTINGS) ?? []).some((settings) => /\btheme(?:Variables)?["']?\s*:/.test(settings)));

const OWN_CLASSES = /(?:^|;)[ \t]*classdef[ \t]+([\w-]+(?:[ \t]*,[ \t]*[\w-]+)*)/gim;

/**
 * `source` with a `classDef` line for each of `names` ({ name: [fill, ink] })
 * it uses and does not define itself. `type` is Mermaid's id of the diagram.
 */
export function withColorNames(source, type, names) {
  if (!CLASSDEF_TYPES.includes(type)) return source;
  const own = [...source.matchAll(OWN_CLASSES)].flatMap(([, list]) => list.split(',').map((name) => name.trim()));
  const lines = Object.entries(names)
    .filter(([name]) => !own.includes(name) && new RegExp(`\\b${name}\\b`).test(source))
    .map(([name, [fill, ink]]) => `\nclassDef ${name} fill:${fill},stroke:${ink},color:${ink}`);
  const all = source + lines.join('');
  return all.length <= MERMAID_LIMITS.maxBytes ? all : source;
}
