// The use cases listed at the top of the gallery's first view: a way back to
// a use case (and Slides' starts) after leaving it.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import GalleryColumn from './GalleryColumn';
import { ALL_CATEGORIES, filterGallery, listUseCases } from './galleryFilter';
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
  it('puts use cases with ways to start first, then the rest in Home\'s order, with what each offers', () => {
    const items = listUseCases(manifest);
    const withStarts = TASK_MODES.filter((m) => m.starts?.length).map((m) => m.id);
    const without = TASK_MODES.filter((m) => !m.starts?.length).map((m) => m.id);
    expect(items.map((item) => item.mode.id)).toEqual([...withStarts, ...without]);
    expect(items[0]).toMatchObject({ mode: mode('slides'), starts: 3, examples: 1 });
    expect(items.find((item) => item.mode.id === 'spreadsheet')).toMatchObject({ starts: 0, examples: 1 });
    expect(items.find((item) => item.mode.id === 'website')).toMatchObject({ examples: 0, samples: mode('website').samples.length });
  });

  it('moves a use case up beside Slides once it has ways to start of its own', () => {
    const research = mode('wide-research');
    research.starts = [{ id: 'brief', icon: 'telescope', label: 'A brief', description: 'On any topic', placeholder: 'What should it cover?' }];
    try {
      expect(listUseCases(manifest).slice(0, 2).map((item) => item.mode.id)).toEqual(['slides', 'wide-research']);
    } finally {
      delete research.starts;
    }
  });

  it('keeps the use cases a search names, by name or plain words', () => {
    expect(listUseCases(manifest, 'deck').map((item) => item.mode.id)).toEqual(['slides']);
    expect(listUseCases(manifest, 'excel').map((item) => item.mode.id)).toEqual(['spreadsheet']);
    expect(listUseCases(manifest, 'zebra')).toEqual([]);
  });

  it('is offered on the All tab without a use case only', () => {
    expect(filterGallery(manifest).useCases.length).toBe(TASK_MODES.length);
    expect(filterGallery(manifest, { mode: 'slides' }).useCases).toEqual([]);
    expect(filterGallery(manifest, { category: 'Your documents' }).useCases).toEqual([]);
  });
});

describe('The use case list in the gallery', () => {
  it('lists the use cases above Start here, Slides first with its ways to start and its finished example', () => {
    render(<Column />);
    const names = rows().map((row) => row.querySelector('.font-semibold').textContent);
    expect(names[0]).toBe('Slides');
    expect(names).toEqual(listUseCases(manifest).map((item) => item.mode.chipNoun || item.mode.chipLabel));
    expect(rows()[0]).toHaveAccessibleName('Slides 3 ways to start · 1 finished example');
    expect(within(list()).getByRole('button', { name: /^Spreadsheet/ })).toHaveAccessibleName('Spreadsheet 1 finished example');
    expect(within(list()).getByRole('button', { name: /^Website/ }))
      .toHaveAccessibleName(`Website ${mode('website').samples.length} prompts to try`);
    const startHere = screen.getByRole('heading', { name: 'Start here' });
    expect(list().compareDocumentPosition(startHere) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('opens a picked use case, and records it as picked from the list', async () => {
    const onPickUseCase = vi.fn();
    render(<Column onPickUseCase={onPickUseCase} />);
    await userEvent.setup().click(within(list()).getByRole('button', { name: /^Website/ }));
    expect(onPickUseCase).toHaveBeenCalledWith('website');
    expect(trackGalleryUseCaseOpened).toHaveBeenCalledWith('website', 'list');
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
    expect(onPickUseCase).toHaveBeenCalledWith('slides');
    await user.tab();
    expect(document.activeElement).toBe(rows()[1]);
    await user.keyboard(' ');
    expect(onPickUseCase).toHaveBeenLastCalledWith(rows()[1].dataset.useCase);
  });

  it('follows a search: only the use cases it names, recorded as from search', async () => {
    const onPickUseCase = vi.fn();
    render(<Column onPickUseCase={onPickUseCase} />);
    const user = userEvent.setup();
    await user.type(screen.getByRole('searchbox', { name: 'Search examples' }), 'deck');
    expect(rows().map((row) => row.dataset.useCase)).toEqual(['slides']);
    await user.click(rows()[0]);
    expect(trackGalleryUseCaseOpened).toHaveBeenCalledWith('slides', 'search');
    await user.clear(screen.getByRole('searchbox', { name: 'Search examples' }));
    await user.type(screen.getByRole('searchbox', { name: 'Search examples' }), 'zebra');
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
