// How the person begins with a use case the gallery is on: picked there, or
// already picked by the link they came from, and recorded either way.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useHomeGallery } from './useHomeGallery';

const { trackUseCaseStartPicked } = vi.hoisted(() => ({ trackUseCaseStartPicked: vi.fn() }));
vi.mock('../../lib/analytics', async (importOriginal) => ({
  ...(await importOriginal()),
  trackUseCaseStartPicked,
  trackGalleryShown: vi.fn(),
  trackGalleryClosed: vi.fn(),
  trackGalleryExampleStarted: vi.fn(),
  trackGalleryUnavailable: vi.fn(),
}));

const LIST = {
  version: 1,
  sections: [{ category: 'Presentations', line: '', ids: ['turn-a-report-into-a-presentation'] }],
  startHere: [],
  entries: [{
    id: 'turn-a-report-into-a-presentation', mode: 'slides', title: 'Turn a report into a presentation', category: 'Presentations',
    thumbnail: '/gallery-examples/thumbs/r.webp', example: { src: '/gallery-examples/r.html' },
  }],
};

async function mounted() {
  const hook = renderHook(() => useHomeGallery({
    onHome: true, tasks: [], tasksStatus: 'ready', consoleUrl: 'https://console.example.test', offered: true,
  }));
  await waitFor(() => expect(hook.result.current.manifest).not.toBeNull());
  return hook;
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => LIST })));
  trackUseCaseStartPicked.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe('useHomeGallery starts', () => {
  it('moves to a use case the box took without opening, dropping a start of another use case', async () => {
    const { result } = await mounted();
    act(() => result.current.showFor('slides', { start: 'improve' }));
    act(() => result.current.hide('button'));
    act(() => result.current.followMode('website'));
    expect(result.current.open).toBe(false);
    expect(result.current.place.mode).toBe('website');
    expect(result.current.pickedStart).toBeNull();
  });

  it('stays where it is on the use case the box already shares, the picked start and search included', async () => {
    const { result } = await mounted();
    act(() => result.current.showFor('slides', { start: 'improve' }));
    act(() => result.current.setPlace((current) => ({ ...current, query: 'quarterly' })));
    act(() => result.current.followMode('slides'));
    expect(result.current.place).toMatchObject({ mode: 'slides', query: 'quarterly' });
    expect(result.current.pickedStart).toBe('improve');
  });

  it('opens on a use case with no start picked when none was named', async () => {
    const { result } = await mounted();
    act(() => result.current.showFor('slides'));
    expect(result.current.pickedStart).toBeNull();
    expect(trackUseCaseStartPicked).not.toHaveBeenCalled();
  });

  it('keeps a start the link named, and records it once as coming from the link', async () => {
    const { result, rerender } = await mounted();
    act(() => result.current.showFor('slides', { start: 'improve' }));
    expect(result.current.open).toBe(true);
    expect(result.current.pickedStart).toBe('improve');
    rerender();
    expect(trackUseCaseStartPicked).toHaveBeenCalledTimes(1);
    expect(trackUseCaseStartPicked).toHaveBeenCalledWith('slides', 'improve', { fromLink: true });
  });

  it('records each start the person picks as their own pick, and switches to it', async () => {
    const { result } = await mounted();
    act(() => result.current.showFor('slides', { start: 'make' }));
    trackUseCaseStartPicked.mockClear();
    act(() => result.current.pickStart('document'));
    expect(result.current.pickedStart).toBe('document');
    act(() => result.current.pickStart('improve'));
    expect(result.current.pickedStart).toBe('improve');
    expect(trackUseCaseStartPicked.mock.calls).toEqual([
      ['slides', 'document', { fromLink: false }],
      ['slides', 'improve', { fromLink: false }],
    ]);
  });

  it('picks nothing while the column is on every use case', async () => {
    const { result } = await mounted();
    act(() => result.current.show('button'));
    act(() => result.current.pickStart('make'));
    expect(result.current.pickedStart).toBeNull();
    expect(trackUseCaseStartPicked).not.toHaveBeenCalled();
  });

  it('forgets the start with the use case: cleared, or closed before anything was written', async () => {
    const { result } = await mounted();
    act(() => result.current.showFor('slides', { start: 'improve' }));
    act(() => result.current.clearMode());
    expect(result.current.pickedStart).toBeNull();

    act(() => result.current.showFor('slides'));
    act(() => result.current.pickStart('make'));
    act(() => { result.current.close('button', { untouched: true }); });
    expect(result.current.pickedStart).toBeNull();
    expect(result.current.place.mode).toBeNull();
  });

  it('keeps the start when the column is closed after something was written', async () => {
    const { result } = await mounted();
    act(() => result.current.showFor('slides'));
    act(() => result.current.pickStart('improve'));
    act(() => { result.current.close('escape', { untouched: false }); });
    expect(result.current.pickedStart).toBe('improve');
  });

  it('lets an example started from the column replace the start', async () => {
    const { result } = await mounted();
    act(() => result.current.showFor('slides', { start: 'improve' }));
    act(() => result.current.start(result.current.manifest.entries[0], false));
    expect(result.current.pickedStart).toBeNull();
  });

  it('lets go of a start that is used up and keeps the use case', async () => {
    const { result } = await mounted();
    act(() => result.current.showFor('slides', { start: 'improve' }));
    act(() => result.current.releaseStart());
    expect(result.current.pickedStart).toBeNull();
    expect(result.current.place.mode).toBe('slides');
  });
});
