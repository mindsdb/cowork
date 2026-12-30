// Shared artifact-liveness store — one source of truth for "does the artifact
// behind this card still exist", consumed by the conversation's inline cards.
//
// Modeled on lib/skillsStore.ts: a module-level cache plus a subscriber set
// surfaced through useSyncExternalStore, because the app has no React Query or
// global store. The artifact list App.jsx already holds cannot answer this: it
// is a system-wide snapshot refreshed on boot, at turn end and on the artifacts
// route; it hears about artifact deletes through onArtifactDeleted, while a
// project delete reloads it directly. Consolidating the two is deliberate debt.
//
// Three indices, all the same shape so one matcher (artifactLiveness) serves
// all of them:
//
//   _index       what the server currently lists. `null` while unloaded or
//                after a failed request — never an empty index, because
//                "loaded and empty" must not be confused with "unknown".
//   _tombstones  deleted through this app in this session. Never expires.
//   _born        created by the agent since the last successful load. EXPIRES
//                (see _load): an index whose request started after the artifact
//                existed is authoritative about it either way, and a born entry
//                that outlived that would permanently mask a deletion made
//                outside the app.
//   _unconfirmed born cards a successful load did NOT list. The server can move
//                a turn's artifact into the project just after the turn ends,
//                so the turn-end load may miss it: those cards keep their cover
//                while the list is read again at RECHECK_DELAYS_MS, and read as
//                deleted only if the last of those reads still lacks them.
//
// An index speaks only for the cards it was asked for after the page first
// showed them. A card that first appears later (a turn that finished while
// the page was away, replayed from history, or one another tab made) was
// made after that request, so the list it is missing from cannot call it
// deleted: the card is asked about once more, with a load that starts after
// it appeared (_seenAtLoad, _loadsStarted, _indexLoad).
//
// The list is also read again when the window comes back (focus, or the page
// turning visible), throttled, so a card never waits for a reload to catch up.

import { useSyncExternalStore } from 'react';

import { deleteArtifact, fetchArtifactsStrict } from '../api';
import {
  artifactKeys,
  buildArtifactIndex,
  emptyArtifactIndex,
  isArtifactDeleted,
  matchesIndex,
  mergeArtifactIndex,
} from './artifactLiveness';
import { ARTIFACT_PUBLISH_FIELDS, withArtifactTitle } from './artifactList';

const GLOBAL_SCOPE_KEY = 'g:';

function globalScope() {
  return { kind: 'global', projectId: '', projectPath: '' };
}

let _scope = globalScope();
let _scopeKey = GLOBAL_SCOPE_KEY;
let _index = null;
// The cards the index was built from, for surfaces that name an artifact by
// its slug (the chat's quick-edit pill, ENG-4227). Same load, same scope.
let _cards = [];
let _cardsById = new Map();
let _cardsBySlug = new Map();
let _tombstones = emptyArtifactIndex();
let _born = emptyArtifactIndex();
// Born entries the in-flight load has promised to account for. Dropped when it
// succeeds; folded back into `_born` when it fails or is superseded.
let _bornPending = null;
// `_born` ∪ `_bornPending`, precomputed so the hook's getSnapshot allocates
// nothing (it runs on every render of every card).
let _bornEffective = _born;
// The cards behind `_born` and `_bornPending`, so a load can tell which of
// them it failed to list.
let _bornCards = [];
let _bornPendingCards = [];
// Born cards the last successful load lacked, and the re-check they wait for.
const RECHECK_DELAYS_MS = [2000, 5000, 10000, 20000];
let _unconfirmed = [];
let _recheckStep = 0;
let _recheckTimer = null;
// A window coming back reads the list again, at most this often.
const FOCUS_RELOAD_MIN_MS = 3000;
let _lastLoadAt = 0;
let _windowListening = false;
let _inFlight = null;
// Loads started so far, the one behind `_index`, and how many had started
// when each card (by its first key) was first asked about.
let _loadsStarted = 0;
let _indexLoad = 0;
const _seenAtLoad = new Map();
let _askQueued = false;
// Bumped by every load and every scope change, so a resolved-but-superseded
// request cannot write a stale index.
let _loadGen = 0;
const _subscribers = new Set();
const _deleteListeners = new Set();
const _renameListeners = new Set();
const _changeListeners = new Set();
// The load generation current at each rename made here: a load that started
// before it can't know the new name and must not take it back.
const _renamedAtGen = new Map();

function _recomputeBorn() {
  const born = _bornPending ? mergeArtifactIndex(_born, _bornPending) : _born;
  _bornEffective = _unconfirmed.length ? mergeArtifactIndex(born, buildArtifactIndex(_unconfirmed)) : born;
}

function _stopRechecks() {
  if (_recheckTimer) clearTimeout(_recheckTimer);
  _recheckTimer = null;
  _recheckStep = 0;
}

// After a successful load: the announced cards it listed are confirmed; the
// rest stay covered until the last scheduled re-check has also missed them.
function _settleAnnounced(announcedNow) {
  const missing = [];
  for (const card of [..._unconfirmed, ...announcedNow]) {
    if (!card || matchesIndex(card, _index)) continue;
    // One entry per artifact: the stream announces a card on every event.
    if (missing.some((kept) => matchesIndex(card, buildArtifactIndex([kept])))) continue;
    missing.push(card);
  }
  const fresh = announcedNow.some((card) => missing.includes(card));
  if (!missing.length) {
    _unconfirmed = [];
    _stopRechecks();
    return;
  }
  if (fresh) _stopRechecks();
  if (_recheckStep >= RECHECK_DELAYS_MS.length) {
    // Read again at every delay and still not listed: it is gone.
    _unconfirmed = [];
    _stopRechecks();
    return;
  }
  _unconfirmed = missing;
  if (!_recheckTimer) {
    _recheckTimer = setTimeout(() => {
      _recheckTimer = null;
      _recheckStep += 1;
      _load({ fresh: true }).catch(() => {});
    }, RECHECK_DELAYS_MS[_recheckStep]);
  }
}

function _onWindowBack() {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  if (_subscribers.size === 0 || Date.now() - _lastLoadAt < FOCUS_RELOAD_MIN_MS) return;
  _load().catch(() => {});
}

function _listenToWindow() {
  if (_windowListening || typeof window === 'undefined') return;
  _windowListening = true;
  window.addEventListener('focus', _onWindowBack);
  document.addEventListener('visibilitychange', _onWindowBack);
}

function _setCards(cards) {
  _cards = cards;
  _cardsById = new Map();
  _cardsBySlug = new Map();
  for (const c of cards) {
    if (c?.id && !_cardsById.has(c.id)) _cardsById.set(c.id, c);
    if (c?.slug && !_cardsBySlug.has(c.slug)) _cardsBySlug.set(c.slug, c);
  }
}

function _notifyRenamed(id, title) {
  for (const listener of _renameListeners) {
    try { listener({ id, title }); } catch { /* a listener's error is its own */ }
  }
}

function _emit() {
  for (const notify of _subscribers) notify();
}

/** Stable string identity of a scope, so an equal-valued object is not a change. */
export function scopeKeyOf(scope) {
  const projectId = scope?.projectId ? String(scope.projectId) : '';
  const projectPath = scope?.projectPath ? String(scope.projectPath) : '';
  if (projectId) return `p:${projectId}`;
  if (projectPath) return `d:${projectPath}`;
  return GLOBAL_SCOPE_KEY;
}

async function _load({ fresh = false } = {}) {
  if (_inFlight && !fresh) return _inFlight;
  const gen = _loadGen + 1;
  _loadGen = gen;
  _loadsStarted += 1;
  const loadNumber = _loadsStarted;
  const scopeAtStart = _scope;
  // Whatever is born so far will be covered by this load's result — IF it
  // succeeds. Anything born while it runs lands in the fresh `_born` and
  // survives, because this load's snapshot cannot contain it.
  _bornPending = _bornPending ? mergeArtifactIndex(_bornPending, _born) : _born;
  _bornPendingCards = [..._bornPendingCards, ..._bornCards];
  _born = emptyArtifactIndex();
  _bornCards = [];
  _recomputeBorn();
  _inFlight = (async () => {
    try {
      const cards = await fetchArtifactsStrict({
        projectId: scopeAtStart.projectId,
        projectPath: scopeAtStart.projectPath,
      });
      if (gen !== _loadGen) return;
      _index = buildArtifactIndex(cards);
      _indexLoad = loadNumber;
      const previous = new Map(_cards.map((c) => [c?.id, c?.title]));
      const merged = cards.map((c) => {
        const stale = c?.id && (_renamedAtGen.get(c.id) ?? -1) >= gen;
        return stale && previous.has(c.id) ? { ...c, title: previous.get(c.id) } : c;
      });
      _setCards(merged);
      // A rename made elsewhere (the agent's) reaches open viewers and lists
      // the same way one made here does.
      for (const c of merged) {
        const before = previous.get(c?.id);
        if (c?.id && before !== undefined && c.title && before !== c.title) _notifyRenamed(c.id, c.title);
      }
      _lastLoadAt = Date.now();
      const announced = _bornPendingCards;
      _bornPending = null;
      _bornPendingCards = [];
      _settleAnnounced(announced);
    } catch {
      if (gen !== _loadGen) return;
      // Fail open. Keep whatever index we had (null on a first failure) and give
      // the born entries their cover back — this load established nothing.
      _born = mergeArtifactIndex(_born, _bornPending);
      _bornCards = [..._bornPendingCards, ..._bornCards];
      _bornPending = null;
      _bornPendingCards = [];
    } finally {
      if (gen === _loadGen) {
        _inFlight = null;
        _recomputeBorn();
        _emit();
      }
    }
  })();
  return _inFlight;
}

/** Which project's artifacts the index should describe. Called from an effect,
 *  never during render — it emits. */
export function setArtifactsScope(scope) {
  const key = scopeKeyOf(scope);
  if (key === _scopeKey) return;
  _scopeKey = key;
  _scope = {
    kind: key === GLOBAL_SCOPE_KEY ? 'global' : 'project',
    projectId: scope?.projectId ? String(scope.projectId) : '',
    projectPath: scope?.projectPath ? String(scope.projectPath) : '',
  };
  // Abandon the in-flight load: its result describes the old scope, and its
  // promise to account for `_bornPending` dies with it.
  _loadGen += 1;
  _inFlight = null;
  _born = mergeArtifactIndex(_born, _bornPending);
  _bornCards = [..._bornPendingCards, ..._bornCards, ..._unconfirmed];
  _bornPending = null;
  _bornPendingCards = [];
  _born = mergeArtifactIndex(_born, buildArtifactIndex(_unconfirmed));
  _unconfirmed = [];
  _stopRechecks();
  _index = null;
  _setCards([]);
  _recomputeBorn();
  _emit();
  if (_subscribers.size > 0) queueMicrotask(_load);
}

/** Re-fetch the index. Concurrent callers share one request, unless `fresh`
 *  asks for one that starts now: a load already in flight may predate a change
 *  the caller knows about (an agent's rename), so the new load supersedes it. */
export function revalidate({ fresh = false } = {}) {
  return _load({ fresh });
}

/** Record a successful deletion. Takes the card the deleting surface holds — a
 *  server card, whose `folder` is what makes it match a chat card's file path. */
export function noteArtifactDeleted(card) {
  if (!card) return;
  _tombstones = mergeArtifactIndex(_tombstones, buildArtifactIndex([card]));
  _emit();
}

/** Record an artifact the agent just made, so a stale index cannot bury it. */
export function noteArtifactCreated(card) {
  // Idempotent short-circuit: this runs on every event of a live stream, and an
  // unconditional _emit() there would re-render every card of the conversation
  // per token.
  if (!card || matchesIndex(card, _bornEffective)) return;
  _born = mergeArtifactIndex(_born, buildArtifactIndex([card]));
  _bornCards = [..._bornCards, card];
  _recomputeBorn();
  _emit();
}

/** Feed a live turn's steps in. Non-Artifact steps and step-less entries are
 *  ignored, so callers can pass the whole array. */
export function noteArtifactsFromSteps(steps) {
  if (!Array.isArray(steps)) return;
  for (const step of steps) {
    if (step?.badge === 'Artifact' && step.data) noteArtifactCreated(step.data);
  }
}

/** Delete, then make every surface agree. Tombstones ONLY after the server
 *  confirms — a failed delete must not bury a live artifact. Rethrows so the
 *  caller keeps showing its toast and rolling its optimistic removal back. */
export async function deleteArtifactAndSync(artifact) {
  const result = await deleteArtifact(artifact);
  noteArtifactDeleted(artifact);
  for (const listener of _deleteListeners) {
    // The server already deleted it, so a listener error must not read as a failed delete.
    try { listener(artifact); } catch { /* ignored */ }
  }
  revalidate().catch(() => {});
  return result;
}

/** Called with the deleted card after every confirmed delete, whichever surface
 *  made it. Returns the unsubscribe function. */
export function onArtifactDeleted(listener) {
  _deleteListeners.add(listener);
  return () => _deleteListeners.delete(listener);
}

/** An artifact's name as it is now, from whichever surface renamed it or a
 *  store load: every list showing its card takes it, since none refetches on a
 *  rename. */
export function noteArtifactRenamed(id, title) {
  _renamedAtGen.set(id, _loadGen);
  const cards = withArtifactTitle(_cards, id, title);
  if (cards !== _cards) {
    _setCards(cards);
    _emit();
  }
  _notifyRenamed(id, title);
}

/** Called with { id, title } on every noteArtifactRenamed. Returns the unsubscribe function. */
export function onArtifactRenamed(listener) {
  _renameListeners.add(listener);
  return () => _renameListeners.delete(listener);
}

const CHANGE_MATCH_FIELDS = ['id', 'stableId', 'path'];

/** A surface changed an artifact's publish state. No refetch. */
export function noteArtifactChanged(card) {
  if (!card) return;
  const change = {};
  for (const key of [...CHANGE_MATCH_FIELDS, ...ARTIFACT_PUBLISH_FIELDS]) {
    if (card[key] !== undefined) change[key] = card[key];
  }
  for (const listener of _changeListeners) {
    try { listener(change); } catch { /* a listener's error is its own */ }
  }
}

/** Called with every noteArtifactChanged's change. Returns the unsubscribe function. */
export function onArtifactChanged(listener) {
  _changeListeners.add(listener);
  return () => _changeListeners.delete(listener);
}

function _firstKey(card) {
  const keys = artifactKeys(card);
  return keys.id || keys.path || keys.projectSlug;
}

// How many loads had started when this card was first asked about.
function _seenAt(card) {
  const key = _firstKey(card);
  if (!key) return 0;
  if (!_seenAtLoad.has(key)) _seenAtLoad.set(key, _loadsStarted);
  return _seenAtLoad.get(key);
}

// Ask the list about a card it was not asked about yet. Once per card: when a
// load started after it appeared failed, the card stays as it is (fail open).
function _askAbout(seenAt) {
  if (_loadsStarted > seenAt || _askQueued) return;
  _askQueued = true;
  queueMicrotask(() => {
    _askQueued = false;
    _load({ fresh: true }).catch(() => {});
  });
}

/** The decision, outside React. */
export function artifactDeletedNow(card, { live = false } = {}) {
  const seenAt = _seenAt(card);
  const deleted = isArtifactDeleted(card, {
    index: _index,
    tombstones: _tombstones,
    born: _bornEffective,
    scope: _scope,
    live,
  });
  if (!deleted || _indexLoad > seenAt || matchesIndex(card, _tombstones)) return deleted;
  // The list predates the card: it cannot know about it yet.
  _askAbout(seenAt);
  return false;
}

function _subscribe(notify) {
  _subscribers.add(notify);
  _listenToWindow();
  // Lazy first load, deferred out of the current render cycle — calling _load()
  // synchronously inside useSyncExternalStore's subscribe can emit before the
  // tree finishes mounting (same reason skillsStore._subscribe defers).
  if (_index === null && !_inFlight) queueMicrotask(_load);
  return () => _subscribers.delete(notify);
}

/**
 * React hook: has this card's artifact been deleted?
 *
 * `false` whenever we are not sure — unloaded index, failed request, card out of
 * the fetched scope, no usable key. getSnapshot returns a boolean, so it is
 * referentially stable by value and cannot loop.
 */
export function useArtifactLiveness(card, { live = false } = {}) {
  return useSyncExternalStore(
    _subscribe,
    () => artifactDeletedNow(card, { live }),
    () => false,
  );
}

function _liveCard(card) {
  return card && !artifactDeletedNow(card) ? card : null;
}

/** The loaded card with this slug, or null (not loaded, not in scope, gone). */
export function artifactCardBySlug(slug) {
  return slug ? _liveCard(_cardsBySlug.get(slug)) : null;
}

/**
 * React hook: the artifact card for a slug, from the same load the liveness
 * index uses (subscribing starts it). Null until it loads or when no card in
 * scope has that slug. The snapshot is the card object itself, which only
 * changes when a load lands, so it cannot loop.
 */
export function useArtifactCardBySlug(slug) {
  return useSyncExternalStore(
    _subscribe,
    () => artifactCardBySlug(slug),
    () => null,
  );
}

/** The loaded card with this id, or null (not loaded, not in scope, gone). */
export function artifactCardById(id) {
  return id ? _liveCard(_cardsById.get(id)) : null;
}

/** React hook: the artifact card for an id; see useArtifactCardBySlug. */
export function useArtifactCardById(id) {
  return useSyncExternalStore(
    _subscribe,
    () => artifactCardById(id),
    () => null,
  );
}

export function __resetForTests() {
  _scope = globalScope();
  _scopeKey = GLOBAL_SCOPE_KEY;
  _index = null;
  _setCards([]);
  _tombstones = emptyArtifactIndex();
  _born = emptyArtifactIndex();
  _bornPending = null;
  _bornCards = [];
  _bornPendingCards = [];
  _unconfirmed = [];
  _stopRechecks();
  _lastLoadAt = 0;
  _loadsStarted = 0;
  _indexLoad = 0;
  _seenAtLoad.clear();
  _askQueued = false;
  _inFlight = null;
  _loadGen += 1;
  _recomputeBorn();
  _subscribers.clear();
  _deleteListeners.clear();
  _renameListeners.clear();
  _changeListeners.clear();
  _renamedAtGen.clear();
}
