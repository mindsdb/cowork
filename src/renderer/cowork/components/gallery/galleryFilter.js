// Search, category tabs and a use case (mode) filter over the gallery's
// examples. Pure, so what a query finds is tested without the column.

import { TASK_MODES, sampleLabel } from '../taskmodes/taskModes';
import { sampleId } from '../../lib/consoleHandoff';

export const ALL_CATEGORIES = 'all';

/** What the gallery calls a use case: its noun ("Apps") where its chip
    reads as an action ("Develop apps"), else its chip label ("Slides"). */
export const nameOfUseCase = (mode) => mode?.chipNoun || mode?.chipLabel || '';

// Plain words people use for what a mode makes, so "excel" or "deck" finds the
// examples even when no title says it.
const MODE_WORDS = {
  slides: 'slides presentation deck powerpoint pptx',
  website: 'website page landing site web',
  apps: 'app tool tracker generator',
  spreadsheet: 'spreadsheet excel xlsx csv sheet table workbook',
  visualization: 'chart dashboard visualization diagram graph',
  'wide-research': 'research report brief email',
  games: 'game play',
};

const fold = (value) => String(value || '')
  .toLocaleLowerCase()
  .normalize('NFKD')
  .replace(/\p{M}/gu, '');

const words = (query) => fold(query).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

export function searchableText(entry) {
  return fold([
    entry.title, entry.description, entry.badge, entry.category, entry.needs,
    MODE_WORDS[entry.mode?.id] || '',
  ].join(' '));
}

/** Whether every word of the query appears in the example, as a word start. */
export function matchesQuery(entry, query) {
  const wanted = words(query);
  if (!wanted.length) return true;
  const haystack = ` ${searchableText(entry).replace(/[^\p{L}\p{N}]+/gu, ' ')}`;
  return wanted.every((word) => haystack.includes(` ${word}`));
}

/** The examples in the order the console lists them: by section, then any left over. */
export function orderedEntries(manifest) {
  const byId = new Map(manifest.entries.map((entry) => [entry.id, entry]));
  const ordered = manifest.sections.flatMap((section) => section.ids.map((id) => byId.get(id)).filter(Boolean));
  const listed = new Set(ordered.map((entry) => entry.id));
  return [...ordered, ...manifest.entries.filter((entry) => !listed.has(entry.id))];
}

/**
 * A use case's sample prompts as gallery entries (ENG-5106), the ones New
 * task offered under its box: each fills the box with its prompt, as that
 * did. A sample the console already shows as a finished example is left out,
 * so it is listed once. Listed under the use case's own name. Its words are
 * read when used, not now: the use cases' translations load with the chat
 * catalog, which may land after the list is built.
 */
export function sampleEntries(modeId, manifest) {
  const mode = TASK_MODES.find((m) => m.id === modeId);
  if (!mode) return [];
  const shown = new Set((manifest?.entries ?? []).filter((entry) => entry.mode?.id === modeId).map((entry) => entry.sample));
  return mode.samples.filter((sample) => !shown.has(sample)).map((sample) => ({
    id: `sample:${modeId}:${sampleId(sample.label)}`,
    mode,
    sample,
    get title() { return sampleLabel(sample); },
    description: '',
    get badge() { return nameOfUseCase(mode); },
    get category() { return nameOfUseCase(mode); },
    needs: '',
    start: null,
    thumbnail: null,
    example: null,
    answer: null,
    files: [],
    sampleInput: null,
    model: '',
    seconds: null,
    isSample: true,
  }));
}

/**
 * The use cases the column can open on, for its first view: those with ways
 * to start (a mode's `starts`) first, then the rest in Home's order. Each
 * carries how many starts, finished examples and sample prompts it has. A
 * search keeps those whose name or plain words match it.
 */
export function listUseCases(manifest, query = '') {
  const listed = TASK_MODES.map((mode) => {
    const examples = (manifest?.entries ?? []).filter((entry) => entry.mode?.id === mode.id).length;
    return { mode, starts: mode.starts?.length ?? 0, examples, samples: sampleEntries(mode.id, manifest).length };
  }).filter(({ mode }) => matchesQuery({ title: nameOfUseCase(mode), badge: mode.pillLabel, mode }, query));
  return [...listed.filter((item) => item.starts), ...listed.filter((item) => !item.starts)];
}

/**
 * What the column lists for a query, a tab and a use case: the matching
 * examples, how many match in each category (so a tab can say it has none),
 * the categories to offer as tabs, and whether to show Start here (only on the
 * untouched All tab with no use case chosen). With a use case (`mode`), only
 * its finished examples and its sample prompts are listed. Without one, on
 * the All tab, the use cases it can open on come first (`useCases`).
 */
export function filterGallery(manifest, { query = '', category = ALL_CATEGORIES, mode = null } = {}) {
  const samples = mode ? sampleEntries(mode, manifest) : [];
  const pool = mode
    ? [...orderedEntries(manifest).filter((entry) => entry.mode?.id === mode), ...samples]
    : orderedEntries(manifest);
  const matching = pool.filter((entry) => matchesQuery(entry, query));
  const categories = [...manifest.sections.map((section) => section.category)];
  if (samples.length && !categories.includes(samples[0].category)) categories.push(samples[0].category);
  const counts = { [ALL_CATEGORIES]: matching.length };
  for (const name of categories) counts[name] = 0;
  for (const entry of matching) counts[entry.category] = (counts[entry.category] || 0) + 1;
  const list = category === ALL_CATEGORIES ? matching : matching.filter((entry) => entry.category === category);
  const searching = words(query).length > 0;
  const startHere = !searching && !mode && category === ALL_CATEGORIES
    ? manifest.startHere.map((id) => manifest.entries.find((entry) => entry.id === id)).filter(Boolean)
    : [];
  const useCases = !mode && category === ALL_CATEGORIES ? listUseCases(manifest, query) : [];
  return { list, counts, categories, startHere, searching, useCases };
}
