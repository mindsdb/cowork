// The use cases listed at the top of the gallery's first view: a way back to
// a use case (and Slides' starts) after leaving it.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import GalleryColumn from './GalleryColumn';
import { ALL_CATEGORIES, filterGallery, listUseCases, sampleEntries } from './galleryFilter';
import { readGalleryManifest } from './galleryManifest';
import { TASK_MODES } from '../taskmodes/taskModes';

const { trackGalleryUseCaseOpened } = vi.hoisted(() => ({ trackGalleryUseCaseOpened: vi.fn() }));
vi.mock('../../lib/analytics', async (importOriginal) => ({ ...(await importOriginal()), trackGalleryUseCaseOpened }));

const manifest = readGalleryManifest({
  version: 1,
  sections: [
    { category: 'Presentations', line: '', ids: ['turn-a-report-into-a-presentation'] },
    { category: 'Your documents', line: '', ids: ['turn-a-bank-statement-into-a-spreadsheet'] },
  ],
  startHere: ['turn-a-bank-statement-into-a-spreadsheet'],
  entries: [
    {
      id: 'turn-a-report-into-a-presentation', mode: 'slides', title: 'Turn a report into a presentation', category: 'Presentations',
      badge: 'Slides', thumbnail: '/gallery-examples/thumbs/r.webp', example: { src: '/gallery-examples/r.html' },
    },
    {
      id: 'turn-a-bank-statement-into-a-spreadsheet', mode: 'spreadsheet', title: 'Turn a bank statement into a spreadsheet',
      category: 'Your documents', badge: 'Workbook', thumbnail: '/gallery-examples/thumbs/s.webp',
      answer: { blocks: [{ type: 'paragraph', text: 'Done.' }] },
    },
  ],
}, 'https://console.example.test/gallery-examples/manifest.json');

const mode = (id) => TASK_MODES.find((m) => m.id === id);

function Column({ onPickUseCase = vi.fn(), initial = {} }) {
  const [place, setPlace] = useState({ query: '', category: ALL_CATEGORIES, mode: null, openId: null, openedFrom: null, ...initial });
  return (
    <GalleryColumn
      manifest={manifest} place={place} onPlaceChange={setPlace} onHide={vi.fn()} onStart={vi.fn()}
      onPickUseCase={onPickUseCase}
    />
  );
}

const list = () => screen.queryByRole('region', { name: 'Use cases' });
const rows = () => within(list()).getAllByRole('button');

beforeEach(() => trackGalleryUseCaseOpened.mockClear());

describe('listUseCases', () => {
  it('lists only the use cases that have ways to start, in Home\'s order, with what each offers', () => {
    const withStarts = TASK_MODES.filter((m) => m.starts?.length).map((m) => m.id);
    expect(withStarts).toEqual(['slides']);
    const items = listUseCases(manifest);
    expect(items.map((item) => item.mode.id)).toEqual(withStarts);
    expect(items[0]).toEqual({ mode: mode('slides'), starts: 3, examples: 1, ideas: sampleEntries('slides', manifest).length });
  });

  it('lists a use case once it has ways to start of its own, after Slides as on Home', () => {
    const research = mode('wide-research');
    research.starts = [{ id: 'brief', icon: 'telescope', label: 'A brief', description: 'On any topic', placeholder: 'What should it cover?' }];
    try {
      expect(listUseCases(manifest).map((item) => item.mode.id)).toEqual(['slides', 'wide-research']);
    } finally {
      delete research.starts;
    }
    expect(listUseCases(manifest).map((item) => item.mode.id)).toEqual(['slides']);
  });

  it('keeps the use cases a search names, by name or plain words', () => {
    expect(listUseCases(manifest, 'deck').map((item) => item.mode.id)).toEqual(['slides']);
    expect(listUseCases(manifest, 'slides').map((item) => item.mode.id)).toEqual(['slides']);
    expect(listUseCases(manifest, 'excel')).toEqual([]);
  });

  it('is offered on the All tab without a use case only', () => {
    expect(filterGallery(manifest).useCases.map((item) => item.mode.id)).toEqual(['slides']);
    expect(filterGallery(manifest, { mode: 'slides' }).useCases).toEqual([]);
    expect(filterGallery(manifest, { category: 'Your documents' }).useCases).toEqual([]);
  });
});

describe('The use case list in the gallery', () => {
  it('lists Slides above Start here, with its ways to start and its finished example', () => {
    render(<Column />);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveAccessibleName('Slides 3 ways to start · 1 finished example');
    const startHere = screen.getByRole('heading', { name: 'Start here' });
    expect(list().compareDocumentPosition(startHere) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('leaves out the finished examples part when the use case has none', () => {
    render(<GalleryColumn manifest={{ ...manifest, entries: manifest.entries.filter((e) => e.mode.id !== 'slides') }} onHide={vi.fn()} onStart={vi.fn()} onPickUseCase={vi.fn()} />);
    expect(rows()[0]).toHaveAccessibleName('Slides 3 ways to start');
  });

  it("counts the sample prompts of a use case shown through its examples, and leaves them out of Slides' line", () => {
    const reports = mode('reports');
    const kpi = {
      id: 'track-monthly-kpis-across-departments', mode: 'visualization', title: 'Build a KPI dashboard', category: 'Presentations',
      badge: 'Dashboard', thumbnail: '/gallery-examples/thumbs/k.webp', example: { src: '/gallery-examples/k.html' },
    };
    const withReport = readGalleryManifest({
      version: 1, sections: [{ category: 'Presentations', line: '', ids: ['turn-a-report-into-a-presentation', kpi.id] }],
      entries: [{
        id: 'turn-a-report-into-a-presentation', mode: 'slides', title: 'Turn a report into a presentation', category: 'Presentations',
        badge: 'Slides', thumbnail: '/gallery-examples/thumbs/r.webp', example: { src: '/gallery-examples/r.html' },
      }, kpi],
    }, 'https://console.example.test/gallery-examples/manifest.json');
    render(<GalleryColumn manifest={withReport} onHide={vi.fn()} onStart={vi.fn()} onPickUseCase={vi.fn()} />);
    const ideas = reports.samples.length - 1;
    expect(ideas).toBeGreaterThan(1);
    expect(within(list()).getByRole('button', { name: /^Reports/ })).toHaveAccessibleName(`Reports 1 finished example · ${ideas} ideas to try`);
    expect(within(list()).getByRole('button', { name: /^Slides/ })).toHaveAccessibleName('Slides 3 ways to start · 1 finished example');
  });

  it('is not shown at all, heading included, when no use case has ways to start', () => {
    const slides = mode('slides');
    const starts = slides.starts;
    delete slides.starts;
    try {
      render(<Column />);
      expect(list()).toBeNull();
      expect(screen.queryByRole('heading', { name: 'Use cases' })).toBeNull();
    } finally {
      slides.starts = starts;
    }
  });

  it('opens a picked use case, and records it as picked from the list', async () => {
    const onPickUseCase = vi.fn();
    render(<Column onPickUseCase={onPickUseCase} />);
    await userEvent.setup().click(rows()[0]);
    expect(onPickUseCase).toHaveBeenCalledWith('slides');
    expect(trackGalleryUseCaseOpened).toHaveBeenCalledWith('slides', 'list');
  });

  it('can be reached and picked with the keyboard', async () => {
    const onPickUseCase = vi.fn();
    render(<Column onPickUseCase={onPickUseCase} />);
    const user = userEvent.setup();
    screen.getByRole('searchbox', { name: 'Search examples' }).focus();
    let guard = 0;
    while (document.activeElement !== rows()[0] && guard++ < 30) await user.tab();
    expect(document.activeElement).toBe(rows()[0]);
    await user.keyboard('{Enter}');
    expect(onPickUseCase).toHaveBeenCalledTimes(1);
    await user.keyboard(' ');
    expect(onPickUseCase).toHaveBeenCalledTimes(2);
    expect(onPickUseCase).toHaveBeenLastCalledWith('slides');
  });

  it('follows a search: only the use cases it names, recorded as from search', async () => {
    const onPickUseCase = vi.fn();
    render(<Column onPickUseCase={onPickUseCase} />);
    const user = userEvent.setup();
    const search = screen.getByRole('searchbox', { name: 'Search examples' });
    await user.type(search, 'deck');
    expect(rows().map((row) => row.dataset.useCase)).toEqual(['slides']);
    await user.click(rows()[0]);
    expect(trackGalleryUseCaseOpened).toHaveBeenCalledWith('slides', 'search');
    await user.clear(search);
    await user.type(search, 'excel');
    expect(list()).toBeNull();
  });

  it('is not shown on a use case, or on another tab', () => {
    const { unmount } = render(<Column initial={{ mode: 'slides' }} />);
    expect(list()).toBeNull();
    unmount();
    render(<Column initial={{ category: 'Your documents' }} />);
    expect(list()).toBeNull();
  });
});
