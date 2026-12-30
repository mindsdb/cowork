import { useCallback, useEffect, useRef, useState, useInsertionEffect } from 'react';
import { host } from '../../../platform/host';
import { PLATFORM_UI } from '../../../lib/deployment';
import { MINDS_CONSOLE_URL } from '../../../lib/mindsUrls';
import { fetchGalleryManifest } from './galleryManifest';
import { ALL_CATEGORIES, finishedEntries } from './galleryFilter';
import {
  galleryOffered, forgetGallerySettled, sendsAtOnce, opensByItself, readGalleryOpen, writeGalleryOpen,
} from './galleryRules';
import {
  trackGalleryShown, trackGalleryClosed, trackGalleryExampleStarted, trackGalleryUnavailable,
  trackGalleryExampleOpened, trackUseCaseStartPicked,
} from '../../lib/analytics';

const OFFERED = galleryOffered({ isWeb: host.isWeb, platformUi: PLATFORM_UI, isMobileShell: host.isMobileShell });
const SURFACE = host.isWeb ? 'web' : 'desktop';
// Where the person is in the column: kept here, not in the column, so folding
// it (which unmounts it) and reopening it returns to the same place.
const START_PLACE = { query: '', category: ALL_CATEGORIES, mode: null, openId: null, openedFrom: null };
/**
 * The Use Case Gallery column's state for the app: the console's list (read
 * once Home is first shown), whether the column is open, and the example the
 * person chose, for Home to place in the composer.
 *
 * It opens when asked (ENG-5106): its button, the checklist's Try an
 * example, or a use case picked under Home's box, which opens it on that use
 * case (`showFor`). On Home it also comes back the way the person last left
 * it, and before any choice of theirs it opens on a first visit (`firstRun`,
 * ENG-5349), where finished examples are the quickest way to a first task.
 */
export function useHomeGallery({
  onHome, tasks, tasksStatus, firstRun = false,
  // Whether Home is the page shown (in either workspace), and which Home it
  // is (homeGalleryWiring's homeInstance): the column starts over when the
  // person leaves Home, or when Home is rebuilt while shown, as either leaves
  // the box without a use case (the text stays). Left out, it never does.
  homeShown, homeInstance,
  // A website link is about to open the column on its use case: until it
  // does (`showFor` from the link, which makes it the visit's own opening) or
  // is let go (`letLinkGo`), the column
  // doesn't open by itself, so the visitor sees it open once, on the link's
  // use case, and it is reported once, as that opening.
  holdForLink = false,
  // Another page shows the examples (the empty Live Artifacts page): read
  // the list there too. Only Home opens the column by itself.
  wanted = false,
  consoleUrl = MINDS_CONSOLE_URL, offered = OFFERED, surface = SURFACE,
}) {
  // `attempt` counts reads, so each failed one is recorded at most once.
  const [list, setList] = useState({ manifest: null, failure: null, attempt: 0 });
  // Whether someone opened the column. Every offered user reads the list (the
  // button and the checklist row need to know it is there), but only a failed
  // read that someone was waiting on is recorded.
  const [neededState, setNeeded] = useState(false);
  const reportedAttemptRef = useRef(0);
  // The person's own open or close this visit; null until they make one, and
  // the column then opens by itself or not (opensByItself).
  const [chosen, setOpen] = useState(null);
  // How they last left it, read once: their choice this visit overrides it.
  const [saved] = useState(() => readGalleryOpen());
  const [linkSettled, setLinkSettled] = useState(false);
  const heldForLink = holdForLink && !linkSettled;
  const opensItself = offered && tasksStatus !== 'loading' && !heldForLink && opensByItself({ saved, firstRun });
  const open = chosen ?? opensItself;
  const needed = neededState || open;
  // Counts requests to move focus into the column: a new value each time the
  // person asks for it, so a request while it is already open moves focus too.
  const [focusSearch, setFocusSearch] = useState(0);
  const [pick, setPick] = useState(null);
  const [place, setPlace] = useState(START_PLACE);
  // How the person wants to begin with the use case the column was opened on
  // (a website link's `start`, such as 'make'), or null. Cleared with the use
  // case.
  const [pickedStart, setPickedStart] = useState(null);
  const requestedRef = useRef(false);
  const openRef = useRef(false);
  const shownItselfRef = useRef(false);
  useInsertionEffect(() => {
    openRef.current = offered && open;
  });

  const load = useCallback(async () => {
    setList((prev) => ({ ...prev, failure: null }));
    const result = await fetchGalleryManifest(consoleUrl, undefined, { surface });
    setList((prev) => (result.manifest
      ? { manifest: result.manifest, failure: null, attempt: prev.attempt + 1 }
      : { manifest: prev.manifest, failure: result.failure, attempt: prev.attempt + 1 }));
  }, [consoleUrl, surface]);

  useEffect(() => {
    if (!needed || !list.failure || reportedAttemptRef.current === list.attempt) return;
    reportedAttemptRef.current = list.attempt;
    trackGalleryUnavailable(list.failure);
  }, [needed, list]);

  useEffect(() => {
    if (!offered || !(onHome || wanted) || requestedRef.current) return;
    requestedRef.current = true;
    load();
  }, [offered, onHome, wanted, load]);

  useEffect(() => { forgetGallerySettled(); }, []);

  // Link openings made before the task list has loaded, recorded once it has.
  const [linkRowsWaiting, setLinkRowsWaiting] = useState(0);
  const linkRowsRecordedRef = useRef(0);
  useEffect(() => {
    if (tasksStatus === 'loading') return;
    while (linkRowsRecordedRef.current < linkRowsWaiting) {
      linkRowsRecordedRef.current += 1;
      trackGalleryShown('mode', { firstVisit: firstRun, fromLink: true });
    }
  }, [linkRowsWaiting, tasksStatus, firstRun]);
  // `remember`: the person opened it, so it opens next time too. An opening
  // Cowork makes for a link isn't their choice.
  const show = useCallback((how, { remember = true, fromLink = false } = {}) => {
    if (!offered) return;
    if (remember) writeGalleryOpen(true);
    // Already open (the checklist row clicked beside it): nothing new was shown.
    if (openRef.current) {
      setFocusSearch((n) => n + 1);
      return;
    }
    setNeeded(true);
    setOpen(true);
    setFocusSearch((n) => n + 1);
    // A link's opening before the task list has loaded is recorded once it
    // has, when the record can say whether this is a first visit.
    if (fromLink && tasksStatus === 'loading') setLinkRowsWaiting((n) => n + 1);
    else trackGalleryShown(how, { firstVisit: firstRun, fromLink });
    if (!list.manifest && list.failure) load();
  }, [offered, list, load, firstRun, tasksStatus]);

  const hide = useCallback((how) => {
    setOpen(false);
    trackGalleryClosed(how);
    // The person closed it: it stays closed next time. A fold Cowork made
    // (an example or a task of theirs started) is not their choice.
    if (how === 'button' || how === 'escape') writeGalleryOpen(false);
  }, []);

  // Opened by itself on Home (the person's last choice, or a first visit):
  // reported once, as how it opened. It doesn't take focus from Home's box.
  useEffect(() => {
    if (!onHome || chosen !== null || !opensItself || shownItselfRef.current) return;
    shownItselfRef.current = true;
    trackGalleryShown(saved ? 'restored' : 'first_run', { firstVisit: firstRun, fromLink: false });
  }, [onHome, chosen, opensItself, saved, firstRun]);

  // A use case picked under Home's box opens the column on it: its finished
  // examples and its sample prompts (galleryFilter.filterGallery's `mode`).
  // `start` is how to begin with it, when the opening named one. Only a
  // website link names one, and the link is the opening a held column waits
  // for, so either makes it the link's (`fromLink`) unless said otherwise.
  // `sample` opens it on that sample's finished example, when the list has it.
  const showFor = useCallback((modeId, { start = null, sample = null, fromLink = Boolean(start) || heldForLink } = {}) => {
    const example = sample ? finishedEntries(list.manifest, modeId).find((entry) => entry.sample === sample) : null;
    setPlace({ ...START_PLACE, mode: modeId, openId: example?.id ?? null });
    if (example) trackGalleryExampleOpened(example.id, 'link');
    setPickedStart(typeof start === 'string' && start ? start : null);
    show('mode', { remember: !fromLink, fromLink });
  }, [show, heldForLink, list.manifest]);

  // The link that held the column won't open it after all.
  const letLinkGo = useCallback(() => setLinkSettled(true), []);

  // The person went back from the column's use case (its "Use cases" link):
  // it shows the list of use cases again.
  const clearMode = useCallback(() => {
    setPlace((current) => (current.mode ? { ...current, mode: null, category: ALL_CATEGORIES } : current));
    setPickedStart(null);
  }, []);

  // Home's box took a use case without the column opening on it: the column
  // moves to it, closed or open, so its button opens on what the box has.
  const followMode = useCallback((modeId) => {
    if (place.mode === modeId) return;
    setPlace({ ...START_PLACE, mode: modeId });
    setPickedStart(null);
  }, [place.mode]);

  // The box was left with no use case (a send, its X, Your work, leaving
  // Home, the column closed before typing): the column starts over on its
  // first view, the list of use cases, with no example, tab or search left
  // over that would cover it. Its own way back (clearMode) and a close
  // after typing keep where the person was.
  const resetPlace = useCallback(() => {
    setPlace(START_PLACE);
    setPickedStart(null);
  }, []);
  const [seenHome, setSeenHome] = useState({ shown: homeShown, instance: homeInstance });
  if (homeShown !== seenHome.shown || homeInstance !== seenHome.instance) {
    setSeenHome({ shown: homeShown, instance: homeInstance });
    const left = seenHome.shown && !homeShown;
    const rebuilt = seenHome.shown && homeShown && homeInstance !== seenHome.instance;
    if (left || rebuilt) {
      setPlace(START_PLACE);
      setPickedStart(null);
    }
  }

  // The person closed the column (its button or Escape). On a use case that
  // nothing was written or attached for yet (`untouched`, galleryRules'
  // releasesUseCase), Home's box lets the use case go, and so does the
  // column: it opens next on every use case. Answers whether it was on a use
  // case, for Home to check its box.
  const close = useCallback((how, { untouched = false } = {}) => {
    const onUseCase = Boolean(place.mode) && (how === 'button' || how === 'escape');
    hide(how);
    if (onUseCase && untouched) resetPlace();
    return onUseCase;
  }, [place.mode, hide, resetPlace]);

  // A start the column was opened with came from a link; one picked in the
  // column is recorded as it is clicked. Each is recorded once.
  const recordedStartRef = useRef(null);
  // Where the starts are offered: in the column, or on Home where there is none.
  const startsWhere = offered ? 'gallery' : 'home';
  useEffect(() => {
    const key = place.mode && pickedStart ? `${place.mode}:${pickedStart}` : null;
    if (key && key !== recordedStartRef.current) trackUseCaseStartPicked(place.mode, pickedStart, { fromLink: true, where: startsWhere });
    recordedStartRef.current = key;
  }, [place.mode, pickedStart, startsWhere]);

  // The person picked how to begin with the use case the column is on.
  const pickStart = useCallback((startId) => {
    if (!place.mode) return;
    recordedStartRef.current = `${place.mode}:${startId}`;
    trackUseCaseStartPicked(place.mode, startId, { fromLink: false, where: startsWhere });
    setPickedStart(startId);
  }, [place.mode, startsWhere]);

  // Home's box no longer has the start's use case, so the column stops
  // showing the start as picked; the use case itself stays.
  const releaseStart = useCallback(() => setPickedStart(null), []);

  // A use case picked from the column's own list: the column opens on it,
  // and `useCaseOpened` (a new value each pick) asks Home to select it in
  // the box, as its button under the box does.
  const [useCaseOpened, setUseCaseOpened] = useState(null);
  const openUseCase = useCallback((modeId) => {
    showFor(modeId);
    setUseCaseOpened((current) => ({ modeId, n: (current?.n ?? 0) + 1 }));
  }, [showFor]);

  // `send` is what the click decided (startsNow), carried with the pick so a
  // pick that waits (Home still loading) does what the button said. An example
  // is a start of its own, so it replaces a picked one.
  const start = useCallback((entry, send = sendsAtOnce(entry)) => {
    trackGalleryExampleStarted(entry.id, send);
    setPickedStart(null);
    setPick({ entry, send, bump: Date.now() });
    hide('started');
  }, [hide]);

  // A pick Home could not take in the visit it was clicked in keeps its
  // example but no longer sends by itself.
  const holdPick = useCallback(() => {
    setPick((current) => (current?.send ? { ...current, send: false } : current));
  }, []);

  // A task of the person's own while the column is open (typed in Home's
  // box, which moves them to the task) passes it over: it folds. A start from
  // the column folds it first.
  const taskCountRef = useRef(tasks.length);
  useEffect(() => {
    const before = taskCountRef.current;
    taskCountRef.current = tasks.length;
    if (tasksStatus === 'ready' && tasks.length > before && openRef.current) hide('own_task');
  }, [tasks.length, tasksStatus, hide]);

  return {
    offered,
    // The list has loaded, so the column has something to show. The button
    // and the checklist row use the gallery only then; otherwise the row
    // keeps today's examples list.
    available: offered && Boolean(list.manifest),
    open: offered && open,
    manifest: list.manifest,
    failure: list.failure,
    retry: load,
    show,
    showFor,
    letLinkGo,
    pickStart,
    releaseStart,
    openUseCase,
    useCaseOpened,
    clearMode,
    resetPlace,
    followMode,
    close,
    hide,
    start,
    pick,
    clearPick: () => setPick(null),
    holdPick,
    focusSearch,
    place,
    setPlace,
    pickedStart,
  };
}
