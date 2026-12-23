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
  reports: 'report dashboard kpi analysis analytics metrics',
  email: 'email mail outreach prospecting leads campaign newsletter follow-up gmail',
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
 * A use case's finished examples. An example belongs to the use case the
 * console lists it under and to any other that shares its sample, and is
 * handed over as that use case's own. A use case shown through its examples
 * (`arrivals`) lists them in the order of its samples.
 */
export function finishedEntries(manifest, modeId) {
  const mode = TASK_MODES.find((m) => m.id === modeId);
  if (!mode || !manifest) return [];
  const entries = orderedEntries(manifest)
    .filter((entry) => entry.mode?.id === modeId || mode.samples.includes(entry.sample))
    .map((entry) => (entry.mode?.id === modeId ? entry : { ...entry, mode }));
  if (!mode.arrivals) return entries;
  return entries.sort((a, b) => mode.samples.indexOf(a.sample) - mode.samples.indexOf(b.sample));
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
  const shown = new Set(finishedEntries(manifest, modeId).map((entry) => entry.sample));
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
 * The use cases listed at the top of the column's first view: those with
 * ways to start (a mode's `starts`), and those shown through their finished
 * examples (`arrivals`) once the console has one, in Home's order, so a use
 * case that gains either is listed without more code. Only those, so the finished
 * examples below stay in view. Each carries how many starts, finished
 * examples and sample prompts (`ideas`) it has. A search keeps those whose
 * name or plain words match it.
 */
export function listUseCases(manifest, query = '') {
  return TASK_MODES
    .filter((mode) => matchesQuery({ title: nameOfUseCase(mode), badge: mode.pillLabel, mode }, query))
    .map((mode) => ({
      mode,
      starts: mode.starts?.length ?? 0,
      examples: finishedEntries(manifest, mode.id).length,
      ideas: sampleEntries(mode.id, manifest).length,
    }))
    .filter((item) => item.starts || (item.mode.arrivals && item.examples));
}

/**
 * What the column lists for a query, a tab and a use case: the matching
 * examples, how many match in each category (so a tab can say it has none),
 * the categories to offer as tabs, and whether to show Start here (only on the
 * untouched All tab with no use case chosen). With a use case (`mode`), only
 * its finished examples and its sample prompts are listed. Without one, on
 * the All tab, the use cases come first (`useCases`).
 */
export function filterGallery(manifest, { query = '', category = ALL_CATEGORIES, mode = null } = {}) {
  const samples = mode ? sampleEntries(mode, manifest) : [];
  const pool = mode
    ? [...finishedEntries(manifest, mode), ...samples]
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
