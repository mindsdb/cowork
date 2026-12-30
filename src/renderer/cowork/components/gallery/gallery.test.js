import { afterEach, describe, expect, it, vi } from 'vitest';
import { readGalleryManifest, fetchGalleryManifest, galleryManifestUrl, GALLERY_MANIFEST_TIMEOUT_MS } from './galleryManifest';
import { filterGallery, finishedEntries, listUseCases, matchesQuery, sampleEntries, ALL_CATEGORIES } from './galleryFilter';
import { TASK_MODES } from '../taskmodes/taskModes';
import { startsNow, galleryOffered, forgetGallerySettled, runMinutes } from './galleryRules';

const CONSOLE = 'https://console.example.test';
const LIST_URL = `${CONSOLE}/gallery-examples/manifest.json`;

const entry = (over) => ({
  category: 'Sales and research',
  badge: 'Brief and email',
  description: 'A brief and a first email.',
  needs: 'Nothing',
  thumbnail: '/gallery-examples/thumbs/x.webp',
  answer: { blocks: [{ type: 'paragraph', text: 'Done.' }] },
  run: { model: 'MindsHub Air', seconds: 187 },
  ...over,
});

const RAW = {
  version: 1,
  sections: [
    { category: 'Sales and research', line: 'Learn about a company.', ids: ['research-a-prospect-and-draft-outreach'] },
    { category: 'Your documents', line: 'Bring a file.', ids: ['turn-a-bank-statement-into-a-spreadsheet'] },
    { category: 'Plans and dashboards', line: 'Plans.', ids: ['build-a-project-rollout-timeline'] },
  ],
  startHere: ['research-a-prospect-and-draft-outreach', 'build-a-project-rollout-timeline'],
  entries: [
    entry({ id: 'research-a-prospect-and-draft-outreach', mode: 'wide-research', title: 'Research a prospect and draft outreach' }),
    entry({
      id: 'turn-a-bank-statement-into-a-spreadsheet', mode: 'spreadsheet', title: 'Turn a bank statement into a spreadsheet',
      category: 'Your documents', badge: 'Workbook', description: 'One transaction per row.',
      files: [{ label: 'The workbook', name: 'statement.xlsx', what: 'Rows', href: '/gallery-examples/statement.xlsx' }],
    }),
    entry({
      id: 'build-a-project-rollout-timeline', mode: 'visualization', title: 'Plan a project rollout timeline',
      category: 'Plans and dashboards', badge: 'Live app', answer: undefined,
      example: { src: '/gallery-examples/rollout-timeline.html', viewUrl: 'https://view.example.test/view/a/b', noun: 'app' },
    }),
  ],
};

const read = (raw = RAW) => readGalleryManifest(raw, LIST_URL);

describe('readGalleryManifest', () => {
  it('keeps examples Cowork can start, tied to its own sample', () => {
    const manifest = read();
    expect(manifest.entries.map((e) => e.id)).toEqual(RAW.entries.map((e) => e.id));
    const prospect = manifest.entries[0];
    expect(prospect.mode.id).toBe('wide-research');
    expect(prospect.sample.prompt).toMatch(/Fernhill Freight/);
  });

  it("keeps the list's start action, and no action for a value it does not know", () => {
    const raw = {
      ...RAW,
      entries: RAW.entries.map((e, i) => ({ ...e, start: ['send', 'fill', 'launch'][i] })),
    };
    expect(read(raw).entries.map((e) => e.start)).toEqual(['send', 'fill', null]);
    expect(read().entries.map((e) => e.start)).toEqual([null, null, null]);
  });

  it('keeps the list when one answer is malformed, and that answer only loses its bad parts', () => {
    const raw = {
      ...RAW,
      entries: RAW.entries.map((e, i) => (i === 0
        ? { ...e, answer: { blocks: [
          { type: 'paragraph', text: 'Still here.' },
          { type: 'list', items: 'One item' },
          { type: 'table', columns: 'A', rows: 'B' },
          { type: 'table', columns: ['A'], rows: [['1'], 'not a row'] },
        ] } }
        : e)),
    };
    const manifest = read(raw);
    expect(manifest.entries.map((e) => e.id)).toEqual(RAW.entries.map((e) => e.id));
    expect(manifest.entries[0].answer.blocks).toEqual([
      { type: 'paragraph', text: 'Still here.' },
      { type: 'list', ordered: false, items: [] },
      { type: 'table', columns: [], rows: [] },
      { type: 'table', columns: ['A'], rows: [['1']] },
    ]);
  });

  it('leaves out an example Cowork has no prompt for, wherever it is named', () => {
    const raw = {
      ...RAW,
      startHere: ['not-a-cowork-sample', ...RAW.startHere],
      sections: [...RAW.sections, { category: 'Games', line: '', ids: ['not-a-cowork-sample'] }],
      entries: [...RAW.entries, entry({ id: 'not-a-cowork-sample', mode: 'games', title: 'Unknown' })],
    };
    const manifest = read(raw);
    expect(manifest.entries.some((e) => e.id === 'not-a-cowork-sample')).toBe(false);
    expect(manifest.startHere).not.toContain('not-a-cowork-sample');
    expect(manifest.sections.map((s) => s.category)).not.toContain('Games');
  });

  it('resolves files against the console and refuses any on another site', () => {
    const raw = {
      ...RAW,
      entries: RAW.entries.map((e, i) => (i === 1
        ? { ...e, files: [...e.files, { label: 'x', name: 'x', href: 'https://elsewhere.test/x.xlsx' }] }
        : e)),
    };
    const statement = read(raw).entries[1];
    expect(statement.thumbnail).toBe(`${CONSOLE}/gallery-examples/thumbs/x.webp`);
    expect(statement.files.map((f) => f.href)).toEqual([`${CONSOLE}/gallery-examples/statement.xlsx`]);
  });

  it('drops an example whose picture is not on the console', () => {
    const raw = { ...RAW, entries: [{ ...RAW.entries[0], thumbnail: 'https://elsewhere.test/x.webp' }, ...RAW.entries.slice(1)] };
    expect(read(raw).entries.map((e) => e.id)).not.toContain('research-a-prospect-and-draft-outreach');
  });

  it('opens a live example only over https', () => {
    const timeline = read().entries[2];
    expect(timeline.example.src).toBe(`${CONSOLE}/gallery-examples/rollout-timeline.html`);
    expect(timeline.example.viewUrl).toBe('https://view.example.test/view/a/b');
    const raw = { ...RAW, entries: RAW.entries.map((e, i) => (i === 2 ? { ...e, example: { ...e.example, viewUrl: 'javascript:alert(1)' } } : e)) };
    expect(read(raw).entries[2].example.viewUrl).toBeNull();
  });

  it('leaves out an example published only for the other surface, and keeps it where it runs', () => {
    const raw = { ...RAW, entries: RAW.entries.map((e, i) => (i === 0 ? { ...e, surfaces: ['desktop'] } : e)) };
    const first = RAW.entries[0].id;
    expect(readGalleryManifest(raw, LIST_URL, { surface: 'web' })?.entries.map((e) => e.id) ?? []).not.toContain(first);
    expect(readGalleryManifest(raw, LIST_URL, { surface: 'desktop' }).entries.map((e) => e.id)).toContain(first);
    expect(readGalleryManifest(RAW, LIST_URL, { surface: 'web' }).entries.map((e) => e.id)).toContain(first);
  });

  it('files an example no section names under its own category', () => {
    const raw = { ...RAW, sections: RAW.sections.slice(0, 1) };
    const manifest = read(raw);
    expect(manifest.sections.map((s) => s.category)).toEqual(['Sales and research', 'Your documents', 'Plans and dashboards']);
  });

  it.each([
    ['a newer version', { ...RAW, version: 2 }],
    ['no entries', { ...RAW, entries: undefined }],
    ['nothing Cowork can start', { ...RAW, entries: [entry({ id: 'nope', mode: 'games', title: 'Nope' })] }],
    ['not a list at all', null],
  ])('shows nothing for %s', (_name, raw) => {
    expect(read(raw)).toBeNull();
  });
});

describe('fetchGalleryManifest', () => {
  const respond = (body, ok = true) => vi.fn(async () => ({ ok, json: async () => body }));

  it('reads the list from the console without credentials', async () => {
    const fetchImpl = respond(RAW);
    const result = await fetchGalleryManifest(`${CONSOLE}/`, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledWith(LIST_URL, expect.objectContaining({ credentials: 'omit', cache: 'no-cache' }));
    expect(result.manifest.entries).toHaveLength(3);
  });

  it.each([
    ['network', async () => { throw new Error('offline'); }],
    ['http', respond(RAW, false)],
    ['invalid', vi.fn(async () => ({ ok: true, json: async () => { throw new SyntaxError('x'); } }))],
    ['invalid', respond({ version: 9 })],
    ['empty', respond({ ...RAW, entries: [] })],
  ])('names the failure: %s', async (failure, fetchImpl) => {
    expect(await fetchGalleryManifest(CONSOLE, fetchImpl)).toEqual({ failure });
  });

  describe('a read that takes too long', () => {
    // A fetch that answers only when it is aborted, as the browser's does.
    const hanging = () => vi.fn((url, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    afterEach(() => vi.useRealTimers());

    it('gives up after the time limit and names it a network failure', async () => {
      vi.useFakeTimers();
      const read = fetchGalleryManifest(CONSOLE, hanging());
      let settled = false;
      read.then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(GALLERY_MANIFEST_TIMEOUT_MS - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await read).toEqual({ failure: 'network' });
    });

    it('gives up on a body that stops arriving', async () => {
      vi.useFakeTimers();
      const fetchImpl = vi.fn(async (url, { signal }) => ({
        ok: true,
        json: () => new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
      }));
      const read = fetchGalleryManifest(CONSOLE, fetchImpl);
      await vi.advanceTimersByTimeAsync(GALLERY_MANIFEST_TIMEOUT_MS);
      expect(await read).toEqual({ failure: 'network' });
    });

    it('still reads a slow list that answers within the limit', async () => {
      vi.useFakeTimers();
      const fetchImpl = vi.fn(() => new Promise((resolve) => {
        setTimeout(() => resolve({ ok: true, json: async () => RAW }), GALLERY_MANIFEST_TIMEOUT_MS - 1000);
      }));
      const read = fetchGalleryManifest(CONSOLE, fetchImpl);
      await vi.advanceTimersByTimeAsync(GALLERY_MANIFEST_TIMEOUT_MS);
      expect((await read).manifest.entries).toHaveLength(3);
    });
  });

  it('builds the address from the console url', () => {
    expect(galleryManifestUrl('https://c.test///')).toBe('https://c.test/gallery-examples/manifest.json');
  });
});

describe('filterGallery', () => {
  const manifest = read();

  it('lists everything in section order with Start here on the untouched All tab', () => {
    const result = filterGallery(manifest);
    expect(result.list.map((e) => e.id)).toEqual([
      'research-a-prospect-and-draft-outreach', 'turn-a-bank-statement-into-a-spreadsheet', 'build-a-project-rollout-timeline',
    ]);
    expect(result.startHere.map((e) => e.id)).toEqual(manifest.startHere);
    expect(result.counts).toEqual({ [ALL_CATEGORIES]: 3, 'Sales and research': 1, 'Your documents': 1, 'Plans and dashboards': 1 });
  });

  it('finds examples by the words people use for what a mode makes', () => {
    const result = filterGallery(manifest, { query: 'Excel' });
    expect(result.list.map((e) => e.id)).toEqual(['turn-a-bank-statement-into-a-spreadsheet']);
    expect(result.searching).toBe(true);
    expect(result.startHere).toEqual([]);
    expect(result.counts['Sales and research']).toBe(0);
  });

  it('needs every word, each at the start of a word', () => {
    expect(matchesQuery(manifest.entries[0], 'prospect email')).toBe(true);
    expect(matchesQuery(manifest.entries[0], 'prospect spreadsheet')).toBe(false);
    expect(matchesQuery(manifest.entries[0], 'rospect')).toBe(false);
  });

  it('ignores case, accents and punctuation', () => {
    expect(matchesQuery(manifest.entries[2], '  TÍMELINE!! ')).toBe(true);
  });

  it('narrows to one tab, and searches within it', () => {
    expect(filterGallery(manifest, { category: 'Your documents' }).list.map((e) => e.id))
      .toEqual(['turn-a-bank-statement-into-a-spreadsheet']);
    expect(filterGallery(manifest, { category: 'Your documents', query: 'timeline' }).list).toEqual([]);
  });
});

describe('startsNow', () => {
  const send = { start: 'send' };
  it('sends at once only an example the list says to send, with no files on Home and a provider set up', () => {
    expect(startsNow(send)).toBe(true);
    expect(startsNow({ start: 'fill' })).toBe(false);
    expect(startsNow(send, { filesAttached: true })).toBe(false);
    expect(startsNow(send, { setupNeeded: true })).toBe(false);
  });
});

describe('galleryOffered', () => {
  it.each([
    [{ isWeb: false, platformUi: true, isMobileShell: false }, true],
    [{ isWeb: true, platformUi: true, isMobileShell: false }, true],
    [{ isWeb: true, platformUi: false, isMobileShell: false }, false],
    [{ isWeb: true, platformUi: true, isMobileShell: true }, false],
  ])('%o → %s', (surface, expected) => {
    expect(galleryOffered(surface)).toBe(expected);
  });
});

describe('runMinutes', () => {
  it('rounds to whole minutes, never below one', () => {
    expect(runMinutes(20)).toBe(1);
    expect(runMinutes(187)).toBe(3);
    expect(runMinutes(null)).toBeNull();
  });
});

describe('forgetGallerySettled', () => {
  it('drops the flag the first-run opening kept, and never throws', () => {
    const storage = { removeItem: vi.fn() };
    forgetGallerySettled(storage);
    expect(storage.removeItem).toHaveBeenCalledWith('anton.gallery.settled');
    expect(() => forgetGallerySettled({ removeItem: () => { throw new Error('blocked'); } })).not.toThrow();
  });
});

/* ENG-5106: a use case picked under New task's box opens the gallery on it,
   listing its finished examples and the sample prompts the box used to offer. */
describe('a use case in the gallery', () => {
  const manifest = read();
  const slides = TASK_MODES.find((m) => m.id === 'slides');
  const spreadsheet = TASK_MODES.find((m) => m.id === 'spreadsheet');

  it("lists a use case's sample prompts as cards that fill the box, under its name", () => {
    const cards = sampleEntries('slides', manifest);
    expect(cards.map((c) => c.sample)).toEqual(slides.samples);
    expect(cards[0]).toMatchObject({ isSample: true, mode: slides, category: slides.chipLabel, title: slides.samples[0].label, thumbnail: null });
    expect(sampleEntries('no-such-mode', manifest)).toEqual([]);
  });

  it('leaves out a sample the console already shows as a finished example', () => {
    const shown = manifest.entries.find((e) => e.mode.id === 'spreadsheet').sample;
    const cards = sampleEntries('spreadsheet', manifest);
    expect(cards.map((c) => c.sample)).not.toContain(shown);
    expect(cards).toHaveLength(spreadsheet.samples.length - 1);
  });

  it('narrows the list to the use case: its examples, then its samples, with no Start here', () => {
    const view = filterGallery(manifest, { mode: 'spreadsheet' });
    expect(view.list[0].id).toBe('turn-a-bank-statement-into-a-spreadsheet');
    expect(view.list.slice(1).every((e) => e.isSample && e.mode.id === 'spreadsheet')).toBe(true);
    expect(view.startHere).toEqual([]);
    expect(view.categories).toContain(spreadsheet.chipLabel);
    expect(view.counts[spreadsheet.chipLabel]).toBe(spreadsheet.samples.length - 1);
  });

  it('gives a use case the console has no example for its own samples to show', () => {
    const view = filterGallery(manifest, { mode: 'slides' });
    expect(view.list).toHaveLength(slides.samples.length);
    expect(filterGallery(manifest, { mode: 'slides', category: slides.chipLabel }).list).toHaveLength(slides.samples.length);
  });

  it('lists no samples without a use case', () => {
    expect(filterGallery(manifest).list.some((e) => e.isSample)).toBe(false);
    expect(filterGallery(manifest).categories).toEqual(manifest.sections.map((s) => s.category));
  });
});

describe('releasesUseCase', () => {
  it('lets go of a use case only while nothing was written or attached for it', async () => {
    const { releasesUseCase } = await import('./galleryRules');
    expect(releasesUseCase({ draft: '', attachmentCount: 0 })).toBe(true);
    expect(releasesUseCase({ draft: '   ', attachmentCount: 0 })).toBe(true);
    expect(releasesUseCase({ draft: 'A deck on Q3', attachmentCount: 0 })).toBe(false);
    expect(releasesUseCase({ draft: '', attachmentCount: 1 })).toBe(false);
  });
});

describe('a use case shown through its examples', () => {
  const kpi = entry({ id: 'track-monthly-kpis-across-departments', mode: 'visualization', title: 'Build a KPI dashboard' });
  const rates = entry({ id: 'a-report-that-updates-itself', mode: 'reports', title: 'A report that updates itself' });
  const manifest = read({ ...RAW, entries: [...RAW.entries, kpi, rates] });

  it('lists an example it shares with another use case as its own, in the order of its samples', () => {
    const finished = finishedEntries(manifest, 'reports');
    expect(finished.map((e) => [e.id, e.mode.id])).toEqual([
      ['a-report-that-updates-itself', 'reports'], ['track-monthly-kpis-across-departments', 'reports'],
    ]);
    expect(finishedEntries(manifest, 'visualization').map((e) => e.id)).toContain('track-monthly-kpis-across-departments');
    expect(sampleEntries('reports', manifest).map((e) => e.sample)).not.toContain(finished[1].sample);
  });

  it('is listed among the use cases only once it has an example to show', () => {
    expect(listUseCases(manifest).map((item) => [item.mode.id, item.starts, item.examples])).toEqual([['slides', 3, 0], ['reports', 0, 2], ['email', 0, 1]]);
    expect(listUseCases(read()).map((item) => item.mode.id)).toEqual(['slides', 'email']);
    expect(listUseCases(read({ ...RAW, entries: RAW.entries.slice(1) })).map((item) => item.mode.id)).toEqual(['slides']);
  });

  it('shows a prospect example under Email too, after the examples the email links open', () => {
    expect(finishedEntries(read(), 'email').map((e) => [e.id, e.mode.id])).toEqual([['research-a-prospect-and-draft-outreach', 'email']]);
    expect(finishedEntries(read(), 'wide-research').map((e) => e.id)).toContain('research-a-prospect-and-draft-outreach');
  });
});
