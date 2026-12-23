// How the person begins with a use case the gallery is on: picked there, or
// already picked by the link they came from, and recorded either way.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useHomeGallery } from './useHomeGallery';
import { ALL_CATEGORIES } from './galleryFilter';
import { findArrival } from '../taskmodes/taskModes';

const { trackUseCaseStartPicked, trackGalleryExampleOpened } = vi.hoisted(() => ({ trackUseCaseStartPicked: vi.fn(), trackGalleryExampleOpened: vi.fn() }));
vi.mock('../../lib/analytics', async (importOriginal) => ({
  ...(await importOriginal()),
  trackUseCaseStartPicked,
  trackGalleryExampleOpened,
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
  trackGalleryExampleOpened.mockClear();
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

  it('starts over on its first view when asked, with no use case, start, example, tab or search', async () => {
    const { result } = await mounted();
    act(() => result.current.showFor('slides', { start: 'improve' }));
    act(() => result.current.setPlace((current) => ({ ...current, query: 'report', category: 'Presentations', openId: 'turn-a-report-into-a-presentation', openedFrom: 'list' })));
    act(() => result.current.resetPlace());
    expect(result.current.place).toEqual({ query: '', category: ALL_CATEGORIES, mode: null, openId: null, openedFrom: null });
    expect(result.current.pickedStart).toBeNull();
  });

  it('starts over when Home is left, but keeps a place set before Home is shown', async () => {
    const hook = renderHook(({ homeShown }) => useHomeGallery({
      onHome: true, homeShown, tasks: [], tasksStatus: 'ready', consoleUrl: 'https://console.example.test', offered: true,
    }), { initialProps: { homeShown: false } });
    await waitFor(() => expect(hook.result.current.manifest).not.toBeNull());
    const opened = { query: '', category: ALL_CATEGORIES, mode: null, openId: 'turn-a-report-into-a-presentation', openedFrom: null };
    act(() => hook.result.current.setPlace(opened));
    hook.rerender({ homeShown: true });
    expect(hook.result.current.place).toEqual(opened);

    act(() => hook.result.current.showFor('slides', { start: 'make' }));
    act(() => hook.result.current.setPlace((current) => ({ ...current, query: 'report', openId: 'turn-a-report-into-a-presentation' })));
    hook.rerender({ homeShown: false });
    expect(hook.result.current.place).toEqual({ query: '', category: ALL_CATEGORIES, mode: null, openId: null, openedFrom: null });
    expect(hook.result.current.pickedStart).toBeNull();
  });

  it('starts over when Home is rebuilt while shown, and not when it is rebuilt while another page is', async () => {
    const hook = renderHook(({ homeShown, homeInstance }) => useHomeGallery({
      onHome: true, homeShown, homeInstance, tasks: [], tasksStatus: 'ready', consoleUrl: 'https://console.example.test', offered: true,
    }), { initialProps: { homeShown: true, homeInstance: 'wide' } });
    await waitFor(() => expect(hook.result.current.manifest).not.toBeNull());
    act(() => hook.result.current.showFor('slides', { start: 'make' }));
    hook.rerender({ homeShown: true, homeInstance: 'phone' });
    expect(hook.result.current.place.mode).toBeNull();
    expect(hook.result.current.pickedStart).toBeNull();

    hook.rerender({ homeShown: false, homeInstance: 'phone' });
    const opened = { query: '', category: ALL_CATEGORIES, mode: null, openId: 'turn-a-report-into-a-presentation', openedFrom: null };
    act(() => hook.result.current.setPlace(opened));
    hook.rerender({ homeShown: false, homeInstance: 'wide' });
    hook.rerender({ homeShown: true, homeInstance: 'wide' });
    expect(hook.result.current.place).toEqual(opened);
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
    expect(trackUseCaseStartPicked).toHaveBeenCalledWith('slides', 'improve', { fromLink: true, where: 'gallery' });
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
      ['slides', 'document', { fromLink: false, where: 'gallery' }],
      ['slides', 'improve', { fromLink: false, where: 'gallery' }],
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

  it('records a start held where the gallery is not offered (a phone) as picked on Home', async () => {
    const hook = renderHook(() => useHomeGallery({
      onHome: true, tasks: [], tasksStatus: 'ready', consoleUrl: 'https://console.example.test', offered: false,
    }));
    act(() => hook.result.current.showFor('slides', { start: 'improve' }));
    expect(hook.result.current.open).toBe(false);
    expect(hook.result.current.pickedStart).toBe('improve');
    act(() => hook.result.current.pickStart('make'));
    expect(trackUseCaseStartPicked.mock.calls).toEqual([
      ['slides', 'improve', { fromLink: true, where: 'home' }],
      ['slides', 'make', { fromLink: false, where: 'home' }],
    ]);
  });

  it('opens a link\'s example where the list has it, and the use case\'s list where it doesn\'t', async () => {
    const { result } = await mounted();
    const sample = result.current.manifest.entries[0].sample;
    act(() => result.current.showFor('slides', { start: 'make', sample }));
    expect(result.current.place).toMatchObject({ mode: 'slides', openId: 'turn-a-report-into-a-presentation' });
    expect(trackGalleryExampleOpened).toHaveBeenCalledExactlyOnceWith('turn-a-report-into-a-presentation', 'link');
    act(() => result.current.showFor('reports', { start: 'automate', sample: findArrival('reports', 'automate').sample }));
    expect(result.current.place).toMatchObject({ mode: 'reports', openId: null });
    expect(trackUseCaseStartPicked).toHaveBeenLastCalledWith('reports', 'automate', { fromLink: true, where: 'gallery' });
  });
});
