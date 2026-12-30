// A video artifact's review state in the viewer (ENG-6072): where the file
// plays from, its sidecar (scenes, versions), the time on screen, the range
// selected on the timeline, the time comments as markers, and the scope the
// "Ask for a change" bar sends with a request.
//
// The desktop's local server streams the file to the <video> element itself
// (the main process adds the token to the renderer's loopback requests, and
// the server answers range requests, so seeking needs no download). Anywhere
// else nothing can put the credential on a media request: the web asks for a
// signed link to each file on the draft host (the draft links' route, with
// the file's path) where the deployment has them, and otherwise reads the
// file with the credential and plays it from a blob, as images are.
//
// The time is kept in a ref at full precision and in state by the second, so
// labels ("At 0:12") follow playback without the viewer rendering every frame.

import { useCallback, useEffect, useInsertionEffect, useMemo, useRef, useState } from 'react';
import { host } from '../../../../platform/host';
import { artifactServeUrl } from '../../../api';
import { fetchAuthenticatedBlob } from '../../../lib/authenticatedResource';
import { isAudioBlob, ownApiUrl } from '../../../lib/audioPreview';
import { useBlobImage } from '../../../hooks/useBlobImage';
import { threadText } from '../../../lib/commentsReducer';
import { parseCommentText } from '../../../lib/commentImages';
import {
  anchorForRequest, formatTimeRange, formatVideoTime, makeTimeAnchor, parseTimeAnchor, sceneAt, spokenTimeRange,
  timeScopeLine,
} from '../../../lib/videoTime';
import { loadVideoSidecar, siblingFileUrl, urlFileName, videoVersions } from '../../../lib/videoSidecar';
import { clipAgentPath } from '../../../lib/videoGenerationApi';
import { soundRequest as buildSoundRequest } from '../../../lib/videoSound';
import { createDraftFileLink } from '../../../lib/artifactWorkspaceApi';
import { usesDraftLink } from '../htmlPreviewSource';
import { canFetchDraftWithCredentials, draftNavigationIsAuthorized, withArtifactVersion } from '../artifactPreviewUtils';
import i18n from '../../../../lib/i18n';

const tr = (key, vars) => i18n.t(`video.${key}`, { ns: 'artifacts', ...vars });

// Scenes from the main file's sidecar fit a version this close to its length.
const SAME_LENGTH_SECONDS = 0.75;
const MARKER_TEXT_CHARS = 80;

export const SCOPES = ['whole', 'at', 'range'];

/** Where the video's bytes are read: the draft route in org mode, else the serve route. */
export function videoFileUrl(artifact, { orgMode = false } = {}) {
  const apiOrigin = host.getApiOrigin();
  const draft = artifact?.draftUrl || '';
  const draftOk = !!draft && canFetchDraftWithCredentials(draft, apiOrigin);
  const draftHref = draftOk ? new URL(draft, apiOrigin).href : '';
  if (orgMode && draftHref) return draftHref;
  return artifactServeUrl(artifact) || draftHref;
}

// A link is asked for again this long before it expires.
const LINK_EARLY_MS = 60 * 1000;
const NO_LINK = { url: '', href: '', expiresAt: 0, state: '' };

/**
 * Where a sound stem plays from (ENG-6108): always a blob read from our own
 * API (`ownApiUrl`), on the desktop and the web alike, so the player is only
 * ever handed a `blob:` URL made here. `{ src, failed, refresh }` as
 * useVideoSrc; `refresh` reads it again once after a playback error.
 */
export function useStemSrc(url) {
  const own = ownApiUrl(url);
  const [state, setState] = useState({ for: '', src: '', failed: false });
  const [round, setRound] = useState(0);
  const retried = useRef('');
  useEffect(() => {
    if (!own) return undefined;
    let objectUrl = '';
    let live = true;
    fetchAuthenticatedBlob(own)
      .then((blob) => {
        if (!live) return;
        if (!isAudioBlob(blob)) { setState({ for: own, src: '', failed: true }); return; }
        objectUrl = URL.createObjectURL(blob);
        setState({ for: own, src: objectUrl, failed: false });
      })
      .catch(() => { if (live) setState({ for: own, src: '', failed: true }); });
    return () => {
      live = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [own, round]);
  const refresh = useCallback(() => {
    if (!own || retried.current === own) return false;
    retried.current = own;
    setRound((n) => n + 1);
    return true;
  }, [own]);
  const current = own && state.for === own ? state : { src: '', failed: false };
  return { src: current.src, failed: current.failed, refresh };
}

/**
 * What a <video> (or its poster) plays for the file at `url`: the URL itself
 * where the desktop's local server takes the token from the network layer;
 * on the web a signed link from `mintLink(url)` (`{ url, expiresAt }`), asked
 * for again before it expires; else, or where the server has no links (404),
 * a blob read with the credential. `failed` once that fails. `refresh()` asks
 * for a new link after a playback error, once until the next renewal, and
 * says whether it did.
 */
export function useVideoSrc(url, mintLink = null) {
  // Asked only for a file: every artifact runs this hook, a video or not.
  const direct = !!url && draftNavigationIsAuthorized(host.isElectron, host.isLocalApiOrigin());
  const linked = !!url && !direct && typeof mintLink === 'function';
  const [link, setLink] = useState(NO_LINK);
  const [round, setRound] = useState(0);
  const [retried, setRetried] = useState('');

  useEffect(() => {
    if (!linked) return undefined;
    let live = true;
    mintLink(url)
      .then((answer) => { if (live) setLink({ url, href: answer.url, expiresAt: answer.expiresAt, state: 'ok' }); })
      .catch((error) => { if (live) setLink({ ...NO_LINK, url, state: error?.status === 404 ? 'blob' : 'failed' }); });
    return () => { live = false; };
  }, [url, linked, mintLink, round]);

  const current = linked && link.url === url ? link : NO_LINK;
  useEffect(() => {
    if (current.state !== 'ok' || !current.expiresAt) return undefined;
    const wait = Math.max(0, current.expiresAt * 1000 - Date.now() - LINK_EARLY_MS);
    const timer = setTimeout(() => {
      setRetried('');
      setRound((value) => value + 1);
    }, wait);
    return () => clearTimeout(timer);
  }, [current.state, current.expiresAt]);

  const blobWanted = !!url && !direct && (!linked || current.state === 'blob');
  const blob = useBlobImage(blobWanted ? url : null, fetchAuthenticatedBlob);
  // Once per file until a renewal: a link that fails again isn't expired.
  const refresh = useCallback(() => {
    if (current.state !== 'ok' || retried === url) return false;
    setRetried(url);
    setRound((value) => value + 1);
    return true;
  }, [current.state, url, retried]);

  const src = direct ? url : current.state === 'ok' ? current.href : blobWanted ? blob.src : '';
  const failed = !url || current.state === 'failed' || (blobWanted && blob.failed);
  return { src, failed, refresh };
}

/**
 * Keeps the playhead when the same file comes back under a new link: the
 * element reloads from 0, so the time and whether it played are noted as it
 * plays and put back once the new source has loaded. `key` names the file.
 */
export function usePlayheadAcrossLinks(src, key) {
  const last = useRef({ time: 0, playing: false });
  const [seen, setSeen] = useState({ src, key });
  const [resuming, setResuming] = useState(false);
  if (seen.src !== src || seen.key !== key) {
    setSeen({ src, key });
    setResuming(!!seen.src && !!src && seen.key === key);
  }
  return {
    note(video) {
      if (!resuming && video) last.current = { time: video.currentTime || 0, playing: !video.paused };
    },
    restore(video) {
      if (!resuming || !video) return;
      setResuming(false);
      video.currentTime = last.current.time;
      if (last.current.playing) video.play?.()?.catch?.(() => {});
    },
  };
}

/** The time comments on the version on screen, as the timeline's markers. */
export function videoMarkers(threads, versionName = '') {
  return (threads || [])
    .filter((thread) => thread && thread.status !== 'dismissed')
    .map((thread) => {
      const anchor = parseTimeAnchor(thread.selector);
      if (!anchor || (anchor.variant || '') !== versionName) return null;
      const words = parseCommentText(threadText(thread) || '').body.replace(/\s+/g, ' ').trim();
      return {
        id: thread.id,
        anchor,
        text: words.length > MARKER_TEXT_CHARS ? `${words.slice(0, MARKER_TEXT_CHARS - 1)}…` : words,
        resolved: thread.status === 'resolved',
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.anchor.start - b.anchor.start);
}

/**
 * @param {object | null} artifact
 * @param {{ enabled: boolean, orgMode?: boolean, draftLinks?: boolean, contentVersion?: string, threads?: object[] }} options
 */
export function useVideoReview(artifact, { enabled, orgMode = false, draftLinks = false, contentVersion = '', threads = [] }) {
  const baseUrl = enabled ? videoFileUrl(artifact, { orgMode }) : '';
  // Signed links to the draft's files, on the web where the deployment has them.
  const mintLink = enabled && orgMode && usesDraftLink(artifact, draftLinks) ? createDraftFileLink : null;
  const mainFile = urlFileName(baseUrl);

  // The sidecar, per file: `{ url, data }` once read (data null when there is none).
  const [sidecar, setSidecar] = useState({ url: '', data: null });
  const [versionSidecar, setVersionSidecar] = useState({ url: '', data: null });
  const [versionFile, setVersionFile] = useState('');
  const [selection, setSelectionState] = useState(null);
  const [scope, setScope] = useState('whole');
  // A sound track the bar's scope is narrowed to (ENG-6108): '' for the whole picture.
  const [track, setTrack] = useState('');
  const [second, setSecond] = useState(0);
  const [duration, setDuration] = useState(0);
  const timeRef = useRef(0);
  const controllerRef = useRef(null);

  // Another artifact (or another file of it) starts over.
  const [baseSeen, setBaseSeen] = useState(baseUrl);
  if (baseSeen !== baseUrl) {
    setBaseSeen(baseUrl);
    setVersionFile('');
    setSelectionState(null);
    setScope('whole');
    setTrack('');
    setSecond(0);
    setDuration(0);
  }

  const sidecarKey = baseUrl ? `${baseUrl}\n${contentVersion}` : '';
  useEffect(() => {
    if (!sidecarKey) return undefined;
    const controller = new AbortController();
    loadVideoSidecar(baseUrl, { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setSidecar({ url: sidecarKey, data }); })
      .catch(() => { if (!controller.signal.aborted) setSidecar({ url: sidecarKey, data: null }); });
    return () => controller.abort();
  }, [baseUrl, sidecarKey]);
  const main = sidecar.url === sidecarKey ? sidecar.data : null;

  const versions = useMemo(() => videoVersions(main, mainFile), [main, mainFile]);
  const version = versions.find((v) => v.file === versionFile) || versions[0] || null;
  const onMain = !version || version.main;
  const versionName = onMain ? '' : version.name;
  const fileUrl = onMain ? baseUrl : siblingFileUrl(baseUrl, version.file);

  // A version other than the main file may have a sidecar of its own.
  const versionKey = !onMain && fileUrl ? `${fileUrl}\n${contentVersion}` : '';
  useEffect(() => {
    if (!versionKey) return undefined;
    const controller = new AbortController();
    loadVideoSidecar(fileUrl, { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setVersionSidecar({ url: versionKey, data }); })
      .catch(() => { if (!controller.signal.aborted) setVersionSidecar({ url: versionKey, data: null }); });
    return () => controller.abort();
  }, [fileUrl, versionKey]);
  const own = versionKey && versionSidecar.url === versionKey ? versionSidecar.data : null;

  // The main file's scenes on another version only when it runs as long
  // (a language version); a cut of another length has its own or none.
  const scenes = useMemo(() => {
    if (onMain) return main?.scenes || [];
    if (own?.scenes?.length) return own.scenes;
    const mainLength = main?.duration || 0;
    return mainLength && duration && Math.abs(mainLength - duration) <= SAME_LENGTH_SECONDS ? main?.scenes || [] : [];
  }, [onMain, main, own, duration]);

  const mediaUrl = enabled && fileUrl ? withArtifactVersion(fileUrl, contentVersion) : '';
  const media = useVideoSrc(mediaUrl, mintLink);
  const src = media.src;
  const failed = enabled && media.failed;
  // The sidecar's poster, shown before the video plays: the version's own, else the main one's.
  const posterFile = (onMain ? main?.poster : own?.poster || main?.poster) || '';
  const posterUrl = enabled && posterFile ? withArtifactVersion(siblingFileUrl(baseUrl, posterFile), contentVersion) : '';
  // A small image, read as a blob on the web: img-src names no draft host.
  const poster = useVideoSrc(posterUrl).src || '';

  // The sound stems beside the file (ENG-6108), each played from its own
  // link the way the video is, so a lane's switch mutes it at once. A version
  // other than the main file has stems only if its own sidecar lists them.
  const audio = (onMain ? main?.audio : own?.audio) || null;
  const stemUrl = (stem) => (enabled && stem?.file ? withArtifactVersion(siblingFileUrl(baseUrl, stem.file), contentVersion) : '');
  const musicStem = useStemSrc(stemUrl(audio?.music));
  const voiceStem = useStemSrc(stemUrl(audio?.voice));
  const sfxStem = useStemSrc(stemUrl(audio?.sfx));

  const onTimeChange = useCallback((value) => {
    timeRef.current = value;
    const whole = Math.floor(value);
    setSecond((prev) => (prev === whole ? prev : whole));
  }, []);

  // Selecting a range on the timeline points the bar's scope at it; clearing
  // it takes the scope back to the whole video.
  const setSelection = useCallback((range) => {
    const next = range && Number.isFinite(range.start) && Number.isFinite(range.end) && range.end - range.start >= 0.2
      ? { start: range.start, end: range.end }
      : null;
    setSelectionState(next);
    setScope((prev) => (next ? 'range' : prev === 'range' ? 'whole' : prev));
  }, []);

  const changeVersion = useCallback((next) => {
    setVersionFile(next?.main ? '' : next?.file || '');
    setSelectionState(null);
    setScope((prev) => (prev === 'range' ? 'whole' : prev));
    setTrack('');
  }, []);

  const markers = useMemo(() => videoMarkers(threads, versionName), [threads, versionName]);

  const seek = useCallback((seconds) => {
    controllerRef.current?.seek?.(seconds);
  }, []);

  const momentAnchor = () => makeTimeAnchor(controllerRef.current?.currentTime?.() ?? timeRef.current, null, versionName);
  const rangeAnchor = () => (selection ? makeTimeAnchor(selection.start, selection.end, versionName) : null);

  // The bar's scope (Whole video · At 0:12 · 0:12–0:15).
  // A track the video doesn't have (another version) narrows nothing.
  const scopeTrack = track && audio?.[track] ? track : '';
  // On a sound track a scope is the whole track or a range: a moment there
  // would read as the whole track (a track anchor without `end`).
  const effectiveScope = (scope === 'range' && !selection) || (scope === 'at' && scopeTrack) ? 'whole' : scope;
  const scopeAnchor = () => (effectiveScope === 'at' ? momentAnchor() : effectiveScope === 'range' ? rangeAnchor() : null);
  const stateRef = useRef(null);
  useInsertionEffect(() => {
    stateRef.current = { scopeAnchor, scenes, selection, duration, versionName, momentAnchor, track: scopeTrack };
  });
  // With a track picked, each choice names it: "Music · whole", "Voice · 0:12–0:20".
  const onTrack = (label) => (scopeTrack ? tr('scope.onTrack', { track: tr(`sound.trackNames.${scopeTrack}`), scope: label }) : label);
  const wholeLabel = scopeTrack ? tr('scope.trackWhole') : tr('scope.whole');
  const scopeOptions = [
    { value: 'whole', label: onTrack(wholeLabel), ariaLabel: onTrack(wholeLabel) },
    ...(scopeTrack ? [] : [{ value: 'at', label: tr('scope.at', { time: formatVideoTime(second) }), ariaLabel: tr('scope.at', { time: formatVideoTime(second) }) }]),
    ...(selection ? [{
      value: 'range',
      label: onTrack(formatTimeRange(selection)),
      ariaLabel: onTrack(tr('scope.range', { range: spokenTimeRange(selection) })),
    }] : []),
  ];
  /** What a request sent now is about: `{ anchor, line, label }`, or null for the whole video. */
  const resolveScope = useCallback(() => {
    const state = stateRef.current;
    const timed = state?.scopeAnchor() || null;
    const picked = state?.track || '';
    if (!timed && !picked) return null;
    // A whole track is a track anchor with no `end` (the server's rule).
    const whole = !timed;
    const anchor = timed ? { ...timed, ...(picked ? { track: picked } : {}) } : { kind: 'time', start: 0, track: picked };
    const trackLabel = picked ? tr(`sound.trackNames.${picked}`) : '';
    const label = whole
      ? tr('sound.scopeWhole', { track: trackLabel })
      : picked ? tr('scope.onTrack', { track: trackLabel, scope: formatTimeRange(anchor) }) : formatTimeRange(anchor);
    return { anchor: anchorForRequest(anchor), line: timeScopeLine(anchor, state.scenes), label };
  }, []);

  /** A sound lane's change request (lib/videoSound), `{ message, options }`, or null. */
  const soundRequest = useCallback((kind, data) => {
    const state = stateRef.current;
    return buildSoundRequest(kind, data, { scenes: state?.scenes || [] });
  }, []);

  /** What a voice call reads of the video: the time, the selection, the scene. */
  const snapshot = useCallback(() => {
    const state = stateRef.current;
    const handle = controllerRef.current;
    const time = handle?.currentTime?.() ?? timeRef.current;
    return {
      time,
      duration: state?.duration || handle?.duration?.() || 0,
      paused: handle?.paused?.() ?? true,
      selection: state?.selection || null,
      scene: sceneAt(time, state?.scenes)?.label || '',
      version: state?.versionName || '',
    };
  }, []);

  /** A comment's anchor from the player: `{ start, end? }` → the selector and its label. */
  const commentAnchor = useCallback((range) => {
    const anchor = makeTimeAnchor(range.start, range.end ?? null, stateRef.current?.versionName || null);
    return anchor ? { selector: JSON.stringify(anchor), label: formatTimeRange(anchor) } : null;
  }, []);

  /**
   * The change request that inserts `clip` (an artifact card) at a moment or
   * over a range (ENG-6075): `{ message, options }` for the bar's send. The
   * anchor scopes it; the message names the clip's artifact and file, which
   * Anton reads to re-cut the video around it.
   */
  const clipInsertRequest = useCallback((range, clip) => {
    const state = stateRef.current;
    const anchor = makeTimeAnchor(range.start, range.end ?? null, state?.versionName || null);
    // The clip as Anton finds it in the workspace; the server passes the text through.
    const path = clipAgentPath(clip);
    if (!anchor || !path) return null;
    const message = tr('insert.request', { path, time: formatTimeRange(anchor) });
    return {
      message,
      options: {
        anchor: anchorForRequest(anchor),
        scopeLine: timeScopeLine(anchor, state?.scenes || []),
        scopeLabel: formatTimeRange(anchor),
      },
    };
  }, []);

  return {
    enabled,
    clipInsertRequest,
    controllerRef,
    src,
    // The file on screen, the same across its links; a playback error asks for a new link.
    sourceKey: mediaUrl,
    retrySource: media.refresh,
    failed,
    poster,
    sidecar: main,
    scenes,
    fps: (onMain ? main?.fps : own?.fps || main?.fps) || null,
    versions,
    version,
    changeVersion,
    markers,
    selection,
    setSelection,
    onTimeChange,
    onDurationChange: setDuration,
    seek,
    scope: effectiveScope,
    setScope,
    // The sound lanes (ENG-6108): the stems, each `{ src, failed, refresh }`,
    // the track the bar's scope is narrowed to, and their change requests.
    audio,
    stems: { music: musicStem, voice: voiceStem, sfx: sfxStem },
    track: scopeTrack,
    setTrack,
    soundRequest,
    hasSoundInfo: !!main?.hasAudio,
    scopeOptions,
    resolveScope,
    snapshot,
    commentAnchor,
  };
}
