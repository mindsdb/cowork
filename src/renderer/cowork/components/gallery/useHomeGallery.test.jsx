import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { StrictMode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useHomeGallery } from './useHomeGallery';
import { GALLERY_OPEN_KEY, opensByItself } from './galleryRules';

const { trackGalleryShown, trackGalleryClosed, trackGalleryExampleStarted, trackGalleryUnavailable } = vi.hoisted(() => ({
  trackGalleryShown: vi.fn(),
  trackGalleryClosed: vi.fn(),
  trackGalleryExampleStarted: vi.fn(),
  trackGalleryUnavailable: vi.fn(),
}));
vi.mock('../../lib/analytics', async (importOriginal) => ({
  ...(await importOriginal()),
  trackGalleryShown, trackGalleryClosed, trackGalleryExampleStarted, trackGalleryUnavailable,
}));

const LIST = {
  version: 1,
  sections: [{ category: 'Games', line: '', ids: ['celestial-merge-2048'] }],
  startHere: [],
  entries: [{
    id: 'celestial-merge-2048', mode: 'games', title: 'Make a merge puzzle game', category: 'Games',
    thumbnail: '/gallery-examples/thumbs/c.webp', example: { src: '/gallery-examples/c.html' },
  }],
};

const respond = (body, ok = true) => vi.fn(async () => ({ ok, json: async () => body }));

const mount = (props) => renderHook((p) => useHomeGallery({
  onHome: true, tasks: [], tasksStatus: 'ready', consoleUrl: 'https://console.example.test', offered: true, ...p,
}), { initialProps: props });

// The column open, as the person opens it: it never opens by itself (ENG-5106).
async function opened(props) {
  const hook = mount(props);
  await waitFor(() => expect(hook.result.current.manifest).not.toBeNull());
  act(() => hook.result.current.show('button'));
  return hook;
}

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal('fetch', respond(LIST));
  for (const fn of [trackGalleryShown, trackGalleryClosed, trackGalleryExampleStarted, trackGalleryUnavailable]) fn.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe('useHomeGallery', () => {
  /* ENG-5106: the column starts closed for everyone, a brand-new account
     included; it opens only when asked. */
  it('stays closed for an account with no tasks, and opens only when asked', async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.manifest).not.toBeNull());
    await new Promise((r) => setTimeout(r, 20));
    expect(result.current.open).toBe(false);
    expect(trackGalleryShown).not.toHaveBeenCalled();
    act(() => result.current.show('button'));
    expect(result.current.open).toBe(true);
  });

  it('opens on a use case picked under the box, starting from that use case', async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.manifest).not.toBeNull());
    act(() => result.current.setPlace({ query: 'game', category: 'Games', mode: null, openId: 'celestial-merge-2048', openedFrom: 'list' }));
    act(() => result.current.showFor('slides'));
    expect(result.current.open).toBe(true);
    expect(result.current.place).toEqual({ query: '', category: 'all', mode: 'slides', openId: null, openedFrom: null });
    expect(trackGalleryShown).toHaveBeenCalledWith('mode', { firstVisit: false, fromLink: false });
  });

  it('keeps the start an opening named, for the column to begin the use case with', async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.manifest).not.toBeNull());
    expect(result.current.pickedStart).toBeNull();
    act(() => result.current.showFor('slides', { start: 'improve' }));
    expect(result.current.open).toBe(true);
    expect(result.current.place.mode).toBe('slides');
    expect(result.current.pickedStart).toBe('improve');
  });

  it('has no start when a use case is opened without one, even after one that had a start', async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.manifest).not.toBeNull());
    act(() => result.current.showFor('slides', { start: 'make' }));
    act(() => result.current.showFor('games'));
    expect(result.current.place.mode).toBe('games');
    expect(result.current.pickedStart).toBeNull();
  });

  it('forgets the start once the use case leaves the box', async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.manifest).not.toBeNull());
    act(() => result.current.showFor('slides', { start: 'document' }));
    act(() => result.current.clearMode());
    expect(result.current.pickedStart).toBeNull();
  });

  it('shows every use case again once the use case leaves the box', async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.manifest).not.toBeNull());
    act(() => result.current.showFor('slides'));
    act(() => result.current.clearMode());
    expect(result.current.place.mode).toBeNull();
    expect(result.current.open).toBe(true);
  });

  it('forgets an untouched use case when closed, so it reopens on every use case', async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.manifest).not.toBeNull());
    act(() => result.current.showFor('slides'));
    let onUseCase;
    act(() => { onUseCase = result.current.close('button', { untouched: true }); });
    expect(onUseCase).toBe(true);
    expect(result.current.open).toBe(false);
    act(() => result.current.show('button'));
    expect(result.current.place.mode).toBeNull();
  });

  it('keeps a use case something was written for when closed', async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.manifest).not.toBeNull());
    act(() => result.current.showFor('slides'));
    act(() => { result.current.close('escape', { untouched: false }); });
    act(() => result.current.show('button'));
    expect(result.current.place.mode).toBe('slides');
  });

  it('keeps the use case when a start closes the column', async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.manifest).not.toBeNull());
    act(() => result.current.showFor('slides'));
    let onUseCase;
    act(() => { onUseCase = result.current.close('start', { untouched: true }); });
    expect(onUseCase).toBe(false);
    expect(result.current.place.mode).toBe('slides');
  });

  it('drops the flag the first-run opening kept', () => {
    window.localStorage.setItem('anton.gallery.settled', '1');
    mount();
    expect(window.localStorage.getItem('anton.gallery.settled')).toBeNull();
  });

  it('starting an example hands it over, folds the column and records both', async () => {
    const { result } = await opened();
    const entry = result.current.manifest.entries[0];
    act(() => result.current.start(entry));
    expect(result.current.pick.entry).toBe(entry);
    expect(result.current.open).toBe(false);
    expect(trackGalleryExampleStarted).toHaveBeenCalledWith('celestial-merge-2048', false);
    expect(trackGalleryClosed).toHaveBeenCalledWith('started');
  });

  it('hands over and records the send decision the click made', async () => {
    const { result } = await opened();
    const entry = { ...result.current.manifest.entries[0], start: 'send' };
    act(() => result.current.start(entry, false));
    expect(result.current.pick.send).toBe(false);
    expect(trackGalleryExampleStarted).toHaveBeenLastCalledWith(entry.id, false);
    act(() => result.current.start(entry, true));
    expect(result.current.pick.send).toBe(true);
    expect(trackGalleryExampleStarted).toHaveBeenLastCalledWith(entry.id, true);
  });

  it('keeps a held pick but stops it sending by itself', async () => {
    const { result } = await opened();
    const entry = result.current.manifest.entries[0];
    act(() => result.current.start(entry, true));
    act(() => result.current.holdPick());
    expect(result.current.pick).toMatchObject({ entry, send: false });
  });

  it('opens from the button with the search focused', async () => {
    const { result } = await opened();
    expect(result.current.open).toBe(true);
    expect(result.current.focusSearch).toBeTruthy();
    expect(trackGalleryShown).toHaveBeenCalledWith('button', { firstVisit: false, fromLink: false });
  });

  it('tries the list again when opened after it could not load', async () => {
    vi.stubGlobal('fetch', respond(LIST, false));
    const { result } = mount();
    await waitFor(() => expect(result.current.failure).toBe('http'));
    expect(result.current.open).toBe(false);

    vi.stubGlobal('fetch', respond(LIST));
    act(() => result.current.show('checklist'));
    await waitFor(() => expect(result.current.manifest).not.toBeNull());
    expect(result.current.failure).toBeNull();
  });

  it('is available only once the list has loaded, so the checklist keeps its examples list otherwise', async () => {
    vi.stubGlobal('fetch', respond(LIST, false));
    const failing = mount();
    expect(failing.result.current.available).toBe(false);
    await waitFor(() => expect(failing.result.current.failure).toBe('http'));
    expect(failing.result.current.available).toBe(false);
    failing.unmount();

    vi.stubGlobal('fetch', respond(LIST));
    const loading = mount({ tasks: [{ id: 't1' }] });
    await waitFor(() => expect(loading.result.current.available).toBe(true));
  });

  it('records a failed read only when someone was waiting on the list', async () => {
    vi.stubGlobal('fetch', respond(LIST, false));
    const { result } = mount({ tasks: [{ id: 't1' }] });
    await waitFor(() => expect(result.current.failure).toBe('http'));
    await new Promise((r) => setTimeout(r, 20));
    expect(trackGalleryUnavailable).not.toHaveBeenCalled();

    // Opening it reads again; that read, which someone waited on, is recorded.
    act(() => result.current.show('button'));
    await waitFor(() => expect(trackGalleryUnavailable).toHaveBeenCalledTimes(1));
    expect(trackGalleryUnavailable).toHaveBeenCalledWith('http');
  });

  it('folds when the person starts a task of their own instead, and stays shut back on Home', async () => {
    const { result, rerender } = await opened();
    // Sending from Home's box moves them to the task, and the list gains it.
    rerender({ onHome: false, tasks: [{ id: 't1' }] });
    rerender({ onHome: true, tasks: [{ id: 't1' }] });
    expect(result.current.open).toBe(false);
    expect(trackGalleryClosed).toHaveBeenCalledWith('own_task');
  });

  it('keeps where the person was across a fold and reopen', async () => {
    const { result } = await opened();
    act(() => result.current.setPlace({ query: 'game', category: 'Games', openId: 'celestial-merge-2048' }));
    act(() => result.current.hide('button'));
    act(() => result.current.show('button'));
    expect(result.current.place).toEqual({ query: 'game', category: 'Games', openId: 'celestial-merge-2048' });
  });

  it('records nothing new when asked to show a column that is already open', async () => {
    const { result } = await opened();
    trackGalleryShown.mockClear();
    act(() => result.current.show('checklist'));
    expect(result.current.open).toBe(true);
    expect(trackGalleryShown).not.toHaveBeenCalled();
  });

  it('asks for focus again each time the column is asked for while it is open', async () => {
    const { result } = await opened();
    const first = result.current.focusSearch;
    act(() => result.current.show('checklist'));
    expect(result.current.focusSearch).toBeTruthy();
    expect(result.current.focusSearch).not.toBe(first);
  });

  it('leaves out examples published for the other surface', async () => {
    vi.stubGlobal('fetch', respond({ ...LIST, entries: [{ ...LIST.entries[0], surfaces: ['desktop'] }] }));
    const { result } = mount({ surface: 'web' });
    await waitFor(() => expect(result.current.failure).toBe('empty'));
    expect(result.current.available).toBe(false);
  });

  it('does nothing where the gallery is not offered', async () => {
    const fetchSpy = respond(LIST);
    vi.stubGlobal('fetch', fetchSpy);
    const { result } = mount({ offered: false });
    act(() => result.current.show('button'));
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.current.open).toBe(false);
  });

  it('reads the list only once Home is shown', async () => {
    const fetchSpy = respond(LIST);
    vi.stubGlobal('fetch', fetchSpy);
    const { rerender } = mount({ onHome: false });
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchSpy).not.toHaveBeenCalled();
    rerender({ onHome: true });
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
  });
});

// ENG-5349: open on a first visit (no task yet), and back the way the person
// last left it on later visits.
describe('useHomeGallery on a first visit, and remembered', () => {
  it('opens by itself on a first visit, without taking focus, and reports it once', async () => {
    const { result } = mount({ firstRun: true });
    expect(result.current.open).toBe(true);
    expect(result.current.focusSearch).toBe(0);
    await waitFor(() => expect(trackGalleryShown).toHaveBeenCalledWith('first_run', { firstVisit: true, fromLink: false }));
    expect(trackGalleryShown).toHaveBeenCalledTimes(1);
  });

  it('waits for the task list before deciding', () => {
    const { result } = mount({ firstRun: true, tasksStatus: 'loading' });
    expect(result.current.open).toBe(false);
  });

  it('stays closed next time once the person closes it, first visit or not', async () => {
    const first = mount({ firstRun: true });
    act(() => { first.result.current.close('button'); });
    expect(first.result.current.open).toBe(false);
    expect(window.localStorage.getItem(GALLERY_OPEN_KEY)).toBe('0');
    first.unmount();
    expect(mount({ firstRun: true }).result.current.open).toBe(false);
  });

  it('opens next time when the person left it open', async () => {
    const first = await opened();
    expect(window.localStorage.getItem(GALLERY_OPEN_KEY)).toBe('1');
    first.unmount();
    const next = mount();
    expect(next.result.current.open).toBe(true);
    await waitFor(() => expect(trackGalleryShown).toHaveBeenLastCalledWith('restored', { firstVisit: false, fromLink: false }));
  });

  it('does not count a fold Cowork made (an example started) as the person closing it', async () => {
    const { result } = mount({ firstRun: true });
    await waitFor(() => expect(result.current.manifest).not.toBeNull());
    act(() => result.current.start(LIST.entries[0]));
    expect(result.current.open).toBe(false);
    expect(window.localStorage.getItem(GALLERY_OPEN_KEY)).toBeNull();
  });
});

// A website link opens the column on its use case with a start, after Home's
// intro. On a first visit, or with the column saved open, that is still the
// one opening the visitor sees and the one reported, and it isn't saved as
// the person's choice.
describe('useHomeGallery with a website link on the way', () => {
  const arrive = async (props) => {
    const hook = mount({ holdForLink: true, ...props });
    await waitFor(() => expect(hook.result.current.manifest).not.toBeNull());
    return hook;
  };

  it('on a first visit waits for the link, then opens once on its use case and start, reported as the link\'s opening', async () => {
    const { result } = await arrive({ firstRun: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(result.current.open).toBe(false);
    expect(trackGalleryShown).not.toHaveBeenCalled();
    act(() => result.current.showFor('slides', { start: 'make' }));
    expect(result.current.open).toBe(true);
    expect(result.current.place.mode).toBe('slides');
    expect(result.current.pickedStart).toBe('make');
    await new Promise((r) => setTimeout(r, 20));
    expect(trackGalleryShown.mock.calls).toEqual([['mode', { firstVisit: true, fromLink: true }]]);
  });

  it('doesn\'t save the link\'s opening as the person\'s choice', async () => {
    const { result } = await arrive({ firstRun: true });
    act(() => result.current.showFor('slides', { start: 'make' }));
    expect(window.localStorage.getItem(GALLERY_OPEN_KEY)).toBeNull();
  });

  it('doesn\'t save the opening a held column waited for, when the link names no start', async () => {
    const { result } = await arrive({ firstRun: true });
    act(() => result.current.showFor('slides'));
    expect(result.current.open).toBe(true);
    expect(window.localStorage.getItem(GALLERY_OPEN_KEY)).toBeNull();
  });

  it('still saves an opening on a use case the person makes', async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.manifest).not.toBeNull());
    act(() => result.current.showFor('slides'));
    expect(window.localStorage.getItem(GALLERY_OPEN_KEY)).toBe('1');
  });

  it('opens on the link\'s use case and start when the person last closed the column', async () => {
    window.localStorage.setItem(GALLERY_OPEN_KEY, '0');
    const { result } = await arrive();
    act(() => result.current.showFor('slides', { start: 'improve' }));
    expect(result.current.open).toBe(true);
    expect(result.current.place.mode).toBe('slides');
    expect(result.current.pickedStart).toBe('improve');
    expect(window.localStorage.getItem(GALLERY_OPEN_KEY)).toBe('0');
  });

  it('with the column saved open, lands on the link\'s use case and start, reported once', async () => {
    window.localStorage.setItem(GALLERY_OPEN_KEY, '1');
    const { result } = await arrive();
    expect(result.current.open).toBe(false);
    act(() => result.current.showFor('slides', { start: 'make' }));
    expect(result.current.open).toBe(true);
    expect(result.current.place.mode).toBe('slides');
    expect(result.current.pickedStart).toBe('make');
    await new Promise((r) => setTimeout(r, 20));
    expect(trackGalleryShown.mock.calls).toEqual([['mode', { firstVisit: false, fromLink: true }]]);
  });

  it('opens by itself as before once the link is let go', async () => {
    const { result } = await arrive({ firstRun: true });
    act(() => result.current.letLinkGo());
    expect(result.current.open).toBe(true);
    await waitFor(() => expect(trackGalleryShown).toHaveBeenCalled());
    expect(trackGalleryShown.mock.calls).toEqual([['first_run', { firstVisit: true, fromLink: false }]]);
  });
});

// home_gallery_shown says whether each opening came on a first visit and
// from a website link, so either group can be counted from the event alone.
describe('useHomeGallery records each opening\'s first visit and link', () => {
  it('a first-visit opening by itself: first visit, not from a link', async () => {
    mount({ firstRun: true });
    await waitFor(() => expect(trackGalleryShown).toHaveBeenCalled());
    expect(trackGalleryShown.mock.calls).toEqual([['first_run', { firstVisit: true, fromLink: false }]]);
  });

  it('an opening by itself on a later visit: not a first visit', async () => {
    window.localStorage.setItem(GALLERY_OPEN_KEY, '1');
    mount();
    await waitFor(() => expect(trackGalleryShown).toHaveBeenCalled());
    expect(trackGalleryShown.mock.calls).toEqual([['restored', { firstVisit: false, fromLink: false }]]);
  });

  it('a link\'s opening on a first visit: first visit, from the link', async () => {
    const { result } = mount({ firstRun: true, holdForLink: true });
    await waitFor(() => expect(result.current.manifest).not.toBeNull());
    act(() => result.current.showFor('slides', { start: 'make' }));
    expect(trackGalleryShown.mock.calls).toEqual([['mode', { firstVisit: true, fromLink: true }]]);
  });

  it('the person\'s own button on a first visit: first visit, not from a link', async () => {
    window.localStorage.setItem(GALLERY_OPEN_KEY, '0');
    const { result } = mount({ firstRun: true });
    await waitFor(() => expect(result.current.manifest).not.toBeNull());
    act(() => result.current.show('button'));
    expect(trackGalleryShown.mock.calls).toEqual([['button', { firstVisit: true, fromLink: false }]]);
  });

  it('the person\'s own button once the first visit is over: neither', async () => {
    window.localStorage.setItem(GALLERY_OPEN_KEY, '0');
    const { result, rerender } = mount({ firstRun: true });
    await waitFor(() => expect(result.current.manifest).not.toBeNull());
    rerender({ firstRun: false });
    act(() => result.current.show('button'));
    expect(trackGalleryShown.mock.calls).toEqual([['button', { firstVisit: false, fromLink: false }]]);
  });

  it('a use case the person opens under the box: not from a link', async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.manifest).not.toBeNull());
    act(() => result.current.showFor('slides'));
    expect(trackGalleryShown.mock.calls).toEqual([['mode', { firstVisit: false, fromLink: false }]]);
  });
});

// A link's opening while the task list loads happens at once; only its record
// waits until the list has loaded, so it can say whether this is a first visit.
describe('useHomeGallery with a link opening while the task list loads', () => {
  const loading = async (props) => {
    const hook = mount({ holdForLink: true, tasksStatus: 'loading', ...props });
    await waitFor(() => expect(hook.result.current.manifest).not.toBeNull());
    act(() => hook.result.current.showFor('slides', { start: 'make' }));
    act(() => hook.result.current.letLinkGo());
    return hook;
  };
  const settle = () => new Promise((r) => { setTimeout(r, 20); });

  it('opens at once on the link\'s use case and start, and records it once the list is ready, as a first visit', async () => {
    const { result, rerender } = await loading({ firstRun: false });
    expect(result.current.open).toBe(true);
    expect(result.current.place.mode).toBe('slides');
    expect(result.current.pickedStart).toBe('make');
    await settle();
    expect(trackGalleryShown).not.toHaveBeenCalled();
    rerender({ holdForLink: true, tasksStatus: 'ready', firstRun: true });
    await settle();
    expect(trackGalleryShown.mock.calls).toEqual([['mode', { firstVisit: true, fromLink: true }]]);
    expect(window.localStorage.getItem(GALLERY_OPEN_KEY)).toBeNull();
  });

  it('records it once, under StrictMode and as the visit moves on', async () => {
    const hook = renderHook((p) => useHomeGallery({
      onHome: true, tasks: [], consoleUrl: 'https://console.example.test', offered: true, holdForLink: true, ...p,
    }), { initialProps: { tasksStatus: 'loading', firstRun: false }, wrapper: StrictMode });
    await waitFor(() => expect(hook.result.current.manifest).not.toBeNull());
    act(() => hook.result.current.showFor('slides', { start: 'make' }));
    act(() => hook.result.current.letLinkGo());
    hook.rerender({ tasksStatus: 'ready', firstRun: true });
    await settle();
    // The first task ends the first visit: the record isn't made again.
    hook.rerender({ tasksStatus: 'ready', firstRun: false });
    await settle();
    expect(trackGalleryShown.mock.calls).toEqual([['mode', { firstVisit: true, fromLink: true }]]);
  });

  it('records it as not a first visit when the list failed', async () => {
    const { rerender } = await loading({ firstRun: false });
    rerender({ holdForLink: true, tasksStatus: 'failed', firstRun: false });
    await settle();
    expect(trackGalleryShown.mock.calls).toEqual([['mode', { firstVisit: false, fromLink: true }]]);
  });

  it('stays open on the link\'s use case with no record while the list never loads', async () => {
    const { result } = await loading({ firstRun: false });
    await new Promise((r) => { setTimeout(r, 100); });
    expect(result.current.open).toBe(true);
    expect(result.current.place.mode).toBe('slides');
    expect(trackGalleryShown).not.toHaveBeenCalled();
  });

  it('records the link\'s opening once even after the person closed it, and their close stands', async () => {
    const { result, rerender } = await loading({ firstRun: false });
    act(() => { result.current.close('button'); });
    rerender({ holdForLink: true, tasksStatus: 'ready', firstRun: true });
    await settle();
    expect(result.current.open).toBe(false);
    expect(window.localStorage.getItem(GALLERY_OPEN_KEY)).toBe('0');
    expect(trackGalleryShown.mock.calls).toEqual([['mode', { firstVisit: true, fromLink: true }]]);
  });

  it('records the person\'s own opening meanwhile at once, not as the link\'s', async () => {
    const { result, rerender } = await loading({ firstRun: false });
    act(() => { result.current.close('button'); });
    act(() => result.current.show('button'));
    expect(trackGalleryShown.mock.calls).toEqual([['button', { firstVisit: false, fromLink: false }]]);
    rerender({ holdForLink: true, tasksStatus: 'ready', firstRun: true });
    await settle();
    expect(trackGalleryShown.mock.calls).toEqual([
      ['button', { firstVisit: false, fromLink: false }],
      ['mode', { firstVisit: true, fromLink: true }],
    ]);
  });
});

describe('opensByItself', () => {
  it('follows the saved choice, else opens only on a first visit', () => {
    expect(opensByItself({ saved: true })).toBe(true);
    expect(opensByItself({ saved: false, firstRun: true })).toBe(false);
    expect(opensByItself({ firstRun: true })).toBe(true);
    expect(opensByItself({})).toBe(false);
  });
});
