// A video artifact in the viewer (ENG-6072): a player with its own controls,
// the timeline (VideoTimeline) with the scenes from the video's sidecar and
// the time comments, and a switcher between the versions the sidecar lists.
// Without a sidecar it is the same player with no scenes and no switcher.
//
// State the rest of the viewer needs (the time, the selected range, the
// version) is owned by useVideoReview; this file draws it and reports the
// player's own events. `controllerRef` gets the handle the viewer seeks with.
//
// Shortcuts, on the player's controls and the timeline: Space or K play and
// pause, ← and → move 5 s, J and L 10 s, , and . one frame, Home and End go to
// the ends, PageUp and PageDown to the scenes, I and O mark a range's ends,
// Escape clears it, M mutes and F goes full screen.

import { useEffect, useId, useImperativeHandle, useInsertionEffect, useRef, useState } from 'react';
import Ico from '../../Icons';
import { Spinner, Tooltip } from '../../ui';
import { currentLocale, useTranslation } from '../../../../lib/i18n';
import { formatTimeRange, formatVideoTime } from '../../../lib/videoTime';
import { VideoTimeline } from './VideoTimeline';
import { SoundLanes } from './SoundLanes';
import { usePlayheadAcrossLinks } from './useVideoReview';
import { mixChanges, savedMix, SOUND_TRACKS } from '../../../lib/videoSound';
import './videoPreview.css';

const STEP_SECONDS = 5;
// A stem this far from the picture is put back in step.
const STEM_DRIFT_SECONDS = 0.08;
const JUMP_SECONDS = 10;
const DEFAULT_FPS = 30;

/** Whether `src` is a blob URL this page made (a stem's audio, read from our own API). */
const isBlobUrl = (src) => typeof src === 'string' && src.startsWith('blob:');

/**
 * Puts each stem in step with the video: its time (on a seek, or once it
 * drifts), rate, and play or pause. `onRefused(name)`: a stem the browser
 * wouldn't play.
 */
export function syncStemsTo(video, stems, action, onRefused = () => {}) {
  if (!video) return;
  for (const name of SOUND_TRACKS) {
    const stem = stems[name];
    if (!stem) continue;
    if (action === 'seek' || Math.abs(stem.currentTime - video.currentTime) > STEM_DRIFT_SECONDS) {
      try { stem.currentTime = video.currentTime; } catch { /* not seekable yet */ }
    }
    stem.playbackRate = video.playbackRate;
    if (action === 'play' && stem.paused) {
      const started = stem.play?.();
      if (started && typeof started.catch === 'function') started.catch(() => onRefused(name));
    }
    if (action === 'pause') stem.pause?.();
  }
}

const isTypingTarget = (el) => !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));

function languageName(code) {
  if (!code) return '';
  try {
    return new Intl.DisplayNames([currentLocale()], { type: 'language' }).of(code) || code;
  } catch {
    return code;
  }
}

/** What the switcher says for a version: its aspect and its language, or its name. */
function versionLabel(version) {
  const parts = [version.aspect, languageName(version.language)].filter(Boolean);
  return parts.length ? parts.join(' · ') : version.name || version.file;
}

export function VideoPreview({
  src,
  // The file `src` plays, the same across its signed links (useVideoSrc):
  // a new link keeps the playhead, a new file starts over.
  sourceKey = '',
  // A playback error: true when a new link is on its way (an expired one).
  onSourceError = null,
  failed = false,
  // The sidecar's poster, shown before the video plays.
  poster = '',
  title = '',
  scenes = [],
  fps = null,
  captions = null,
  versions = [],
  version = null,
  onVersionChange,
  markers = [],
  onMarker,
  selection = null,
  onSelectionChange,
  onTimeChange,
  onDurationChange,
  canComment = false,
  onComment,
  // "Insert clip" at the playhead or over the selection (ENG-6075), called
  // with `{ start, end? }`. Absent: no such button.
  onInsertClip = null,
  // The sound lanes (ENG-6108): `{ audio, stems, track, onTrack, onRequest,
  // offersAdd }` from useVideoReview, or null for none.
  sound = null,
  controllerRef,
}) {
  const { t } = useTranslation('artifacts');
  const rootRef = useRef(null);
  const videoRef = useRef(null);
  const helpId = useId();
  const versionId = useId();
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [mediaError, setMediaError] = useState(false);
  // The start a range is being marked from with I, until O ends it.
  const [markIn, setMarkIn] = useState(null);

  /* The stems (ENG-6108). The video plays its own mix. Once every track the
     sidecar lists has a stem that can play, the lanes' switches work, and
     only while a lane is changed (muted, or at another volume) do the stems
     play beside the picture, the video's mix silenced and the player's volume
     acting on them. A stem that can't be read or played puts the video's mix
     back, with a quiet line: never a mix missing a track. */
  const audio = sound?.audio || null;
  const stemRefs = useRef({});
  const [stemReady, setStemReady] = useState({});
  const [mix, setMix] = useState(() => savedMix(audio));
  const [audioSeen, setAudioSeen] = useState(audio);
  if (audioSeen !== audio) {
    setAudioSeen(audio);
    setMix(savedMix(audio));
    setStemReady({});
  }
  // A stem plays only from a blob read here from our own API (useStemSrc): never a URL from the sidecar.
  const neededTracks = SOUND_TRACKS.filter((name) => audio?.[name]);
  const stemTracks = neededTracks.filter((name) => isBlobUrl(sound?.stems?.[name]?.src));
  const stemsFailed = neededTracks.length > 0 && (Boolean(audio?.incomplete)
    || neededTracks.some((name) => sound?.stems?.[name]?.failed || stemReady[name] === false));
  const stemsReady = neededTracks.length > 0 && !stemsFailed
    && stemTracks.length === neededTracks.length && neededTracks.every((name) => stemReady[name] === true);
  const stemsLive = stemsReady && mixChanges(audio, mix).length > 0;

  const stemsLiveRef = useRef(false);
  // One Audio per stem, made outside the page (it is never shown): silent and
  // paused until every stem can play.
  const stemSources = stemTracks.map((name) => `${name}\n${sound.stems[name].src}`).join('\n');
  const stemRefresh = useRef(null);
  useInsertionEffect(() => {
    stemRefresh.current = (name) => sound?.stems?.[name]?.refresh?.();
  });
  useEffect(() => {
    const lines = stemSources ? stemSources.split('\n') : [];
    const made = {};
    for (let i = 0; i + 1 < lines.length; i += 2) {
      const [name, src] = [lines[i], lines[i + 1]];
      if (!isBlobUrl(src)) continue;
      const stem = new Audio();
      stem.preload = 'auto';
      stem.addEventListener('canplay', () => setStemReady((prev) => (prev[name] === true ? prev : { ...prev, [name]: true })));
      stem.addEventListener('error', () => {
        setStemReady((prev) => ({ ...prev, [name]: false }));
        stemRefresh.current?.(name);
      });
      stem.src = src;
      made[name] = stem;
    }
    stemRefs.current = made;
    return () => {
      for (const stem of Object.values(made)) {
        stem.pause();
        stem.removeAttribute('src');
      }
      stemRefs.current = {};
      setStemReady({});
    };
  }, [stemSources]);
  // A stem the browser won't play (its play() refused): the video's own mix comes back.
  const syncStems = (action) => {
    if (stemsLiveRef.current) syncStemsTo(videoRef.current, stemRefs.current, action, (name) => setStemReady((prev) => ({ ...prev, [name]: false })));
  };
  // Live stems: the video falls silent, and the player's volume moves to the stems.
  useEffect(() => {
    stemsLiveRef.current = stemsLive;
    const video = videoRef.current;
    if (!video) return undefined;
    if (!stemsLive) return undefined;
    const stems = stemRefs.current;
    const before = { muted: video.muted };
    video.muted = true;
    syncStemsTo(video, stems, 'seek');
    if (!video.paused) syncStemsTo(video, stems, 'play', (name) => setStemReady((prev) => ({ ...prev, [name]: false })));
    return () => {
      video.muted = before.muted;
      for (const name of SOUND_TRACKS) stems[name]?.pause?.();
    };
  }, [stemsLive]);
  useEffect(() => {
    for (const name of SOUND_TRACKS) {
      const stem = stemRefs.current[name];
      if (!stem) continue;
      const lane = mix[name] || { on: true, volume: 1 };
      stem.volume = Math.min(1, Math.max(0, volume * (lane.volume ?? 1)));
      stem.muted = muted || !lane.on;
    }
  }, [mix, volume, muted, stemsLive]);

  // A new file (another version, a reload) starts over: the element loads it
  // and reports its own time and duration.
  const [srcSeen, setSrcSeen] = useState(src);
  const fileKey = sourceKey || src;
  const playhead = usePlayheadAcrossLinks(src, fileKey);
  const [keySeen, setKeySeen] = useState(fileKey);
  if (srcSeen !== src) {
    setSrcSeen(src);
    setMediaError(false);
    setPlaying(false);
    if (keySeen !== fileKey) {
      setKeySeen(fileKey);
      setMarkIn(null);
    }
  }

  // The viewer hears every time the player shows, from the loop below too.
  const onTimeRef = useRef(onTimeChange);
  useInsertionEffect(() => {
    onTimeRef.current = onTimeChange;
  });
  const report = (value) => {
    setTime(value);
    onTimeRef.current?.(value);
  };

  // The playhead follows the video smoothly while it plays; `timeupdate`
  // alone comes a few times a second.
  useEffect(() => {
    if (!playing) return undefined;
    let frame = 0;
    const tick = () => {
      const video = videoRef.current;
      if (video) {
        setTime(video.currentTime);
        onTimeRef.current?.(video.currentTime);
        syncStems('drift');
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  useEffect(() => {
    const onChange = () => setFullscreen(!!document.fullscreenElement && document.fullscreenElement === rootRef.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const seek = (seconds) => {
    const video = videoRef.current;
    if (!video) return;
    const end = Number.isFinite(video.duration) ? video.duration : duration;
    const next = Math.min(Math.max(0, seconds), end || Math.max(0, seconds));
    video.currentTime = next;
    report(next);
    syncStems('seek');
  };
  const play = () => {
    const video = videoRef.current;
    if (!video) return;
    const started = video.play?.();
    if (started && typeof started.catch === 'function') started.catch(() => setPlaying(false));
  };
  const pause = () => videoRef.current?.pause?.();
  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) play();
    else pause();
  };
  const stepFrame = (direction) => {
    pause();
    seek((videoRef.current?.currentTime || 0) + direction / (fps || DEFAULT_FPS));
  };
  // With live stems the video stays silent, so mute and volume are the player's own.
  const toggleMute = () => {
    if (stemsLiveRef.current) { setMuted((m) => !m); return; }
    const video = videoRef.current;
    if (video) video.muted = !video.muted;
  };
  const toggleFullscreen = () => {
    const root = rootRef.current;
    if (!root) return;
    if (document.fullscreenElement) void document.exitFullscreen?.();
    else void root.requestFullscreen?.();
  };
  const sceneStart = (direction) => {
    const now = videoRef.current?.currentTime || 0;
    if (direction < 0) {
      // Back to the scene's start, or the one before when already there.
      const before = scenes.filter((s) => s.start < now - 0.5);
      return before.length ? before[before.length - 1].start : 0;
    }
    return scenes.find((s) => s.start > now + 0.01)?.start ?? null;
  };

  useImperativeHandle(controllerRef, () => ({
    seek,
    pause,
    currentTime: () => videoRef.current?.currentTime ?? time,
    paused: () => videoRef.current?.paused ?? true,
    duration: () => duration,
  }));

  const now = () => videoRef.current?.currentTime || 0;
  const onKeyDown = (event) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    if (isTypingTarget(target)) return;
    // A focused button takes Space and Enter as its own click.
    const onButton = target instanceof Element && target.tagName === 'BUTTON' && !target.dataset.playToggle;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const handled = () => { event.preventDefault(); event.stopPropagation(); };
    switch (key) {
      case ' ':
        if (onButton) return;
        handled(); togglePlay(); break;
      case 'k':
        handled(); togglePlay(); break;
      case 'ArrowLeft':
        handled(); seek(now() - STEP_SECONDS); break;
      case 'ArrowRight':
        handled(); seek(now() + STEP_SECONDS); break;
      case 'j':
        handled(); seek(now() - JUMP_SECONDS); break;
      case 'l':
        handled(); seek(now() + JUMP_SECONDS); break;
      case ',':
        handled(); stepFrame(-1); break;
      case '.':
        handled(); stepFrame(1); break;
      case 'Home':
        handled(); seek(0); break;
      case 'End':
        handled(); seek(duration); break;
      case 'PageUp': {
        handled();
        seek(sceneStart(-1));
        break;
      }
      case 'PageDown': {
        handled();
        const next = sceneStart(1);
        if (next !== null) seek(next);
        break;
      }
      case 'i':
        handled(); setMarkIn(now()); break;
      case 'o': {
        handled();
        const start = markIn ?? 0;
        const end = now();
        setMarkIn(null);
        if (Math.abs(end - start) > 0) onSelectionChange?.({ start: Math.min(start, end), end: Math.max(start, end) });
        break;
      }
      case 'Escape':
        if (!selection && markIn === null) return;
        handled(); setMarkIn(null); onSelectionChange?.(null); break;
      case 'm':
        handled(); toggleMute(); break;
      case 'f':
        handled(); toggleFullscreen(); break;
      default:
        break;
    }
  };

  const shownDuration = duration || scenes[scenes.length - 1]?.end || 0;
  const error = failed || mediaError;
  const commentAnchor = selection ? formatTimeRange(selection) : formatVideoTime(time);

  return (
    <div ref={rootRef} className={`video-preview${fullscreen ? ' is-fullscreen' : ''}`} data-testid="video-preview">
      <p id={helpId} className="sr-only">{t('video.shortcutsHelp')}</p>
      <div className="video-preview-stage">
        {error ? (
          <div className="video-preview-message" role="alert">{t('video.failed')}</div>
        ) : !src ? (
          <div className="video-preview-message"><Spinner /> {t('video.loading')}</div>
        ) : null}
        {src && !error && (
          <>
            <video
              ref={videoRef}
              className="video-preview-video"
              src={src}
              poster={poster || undefined}
              preload="metadata"
              playsInline
              aria-label={title || t('video.player')}
              onLoadedMetadata={(event) => {
                const value = Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0;
                setDuration(value);
                onDurationChange?.(value);
                setVolume(event.currentTarget.volume);
                setMuted(event.currentTarget.muted);
                playhead.restore(event.currentTarget);
              }}
              onDurationChange={(event) => {
                const value = Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0;
                setDuration(value);
                onDurationChange?.(value);
              }}
              onTimeUpdate={(event) => {
                playhead.note(event.currentTarget);
                report(event.currentTarget.currentTime);
              }}
              onPlay={(event) => {
                playhead.note(event.currentTarget);
                setPlaying(true);
                syncStems('play');
              }}
              onPause={(event) => {
                playhead.note(event.currentTarget);
                setPlaying(false);
                syncStems('pause');
              }}
              onEnded={() => { setPlaying(false); syncStems('pause'); }}
              onVolumeChange={(event) => {
                if (stemsLiveRef.current) return;
                setVolume(event.currentTarget.volume);
                setMuted(event.currentTarget.muted);
              }}
              onSeeked={() => syncStems('seek')}
              onWaiting={() => syncStems('pause')}
              onPlaying={() => syncStems('play')}
              onRateChange={() => syncStems('drift')}
              onError={() => { if (!onSourceError?.()) setMediaError(true); }}
            >
              <track
                kind="captions"
                src={captions?.src || undefined}
                srcLang={captions?.language || undefined}
                label={captions?.label || undefined}
              />
            </video>
            {/* The whole picture plays and pauses, for the pointer and the keyboard alike. */}
            <button
              type="button"
              className="video-preview-surface"
              data-play-toggle="true"
              aria-label={playing ? t('video.pause') : t('video.play')}
              aria-describedby={helpId}
              onClick={togglePlay}
              onKeyDown={onKeyDown}
            >
              {!playing && <span className="video-preview-bigplay" aria-hidden="true">{Ico.play(32)}</span>}
            </button>
          </>
        )}
      </div>
      <div
        className="video-preview-controls"
        role="toolbar"
        tabIndex={-1}
        aria-label={t('video.controls')}
        aria-describedby={helpId}
        onKeyDown={onKeyDown}
      >
        <VideoTimeline
          time={time}
          duration={shownDuration}
          scenes={scenes}
          markers={markers}
          selection={selection}
          onSeek={seek}
          onScrub={seek}
          onSelect={(range) => { onSelectionChange?.(range); seek(range.start); }}
          onMarker={(marker) => { pause(); seek(marker.anchor.start); onMarker?.(marker); }}
        />
        {sound && (
          <SoundLanes
            audio={audio}
            mix={mix}
            onMix={(name, patch) => setMix((prev) => ({ ...prev, [name]: { ...prev[name], ...patch } }))}
            duration={shownDuration}
            live={stemsReady}
            track={sound.track}
            onTrack={sound.onTrack}
            onRequest={sound.onRequest}
            offersAdd={sound.offersAdd}
            onSeek={seek}
          />
        )}
        {sound && stemsFailed ? (
          <p className="video-preview-sound-note" role="status">{t('video.sound.stemsUnavailable')}</p>
        ) : null}
        <div className="video-preview-row">
          <Tooltip content={playing ? t('video.pause') : t('video.play')}>
            <button
              type="button"
              className="video-preview-btn"
              aria-label={playing ? t('video.pause') : t('video.play')}
              onClick={togglePlay}
              disabled={!src || error}
            >
              {playing ? Ico.pause(16) : Ico.play(16)}
            </button>
          </Tooltip>
          <span className="video-preview-time" aria-hidden="true">
            {formatVideoTime(time)} / {formatVideoTime(shownDuration)}
          </span>
          <span className="video-preview-volume">
            <Tooltip content={muted ? t('video.unmute') : t('video.mute')}>
              <button
                type="button"
                className="video-preview-btn"
                aria-label={muted ? t('video.unmute') : t('video.mute')}
                aria-pressed={muted}
                onClick={toggleMute}
                disabled={!src || error}
              >
                {muted || volume === 0 ? Ico.volumeOff(16) : Ico.volume(16)}
              </button>
            </Tooltip>
            <input
              type="range"
              className="video-preview-volume-slider"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              aria-label={t('video.volume')}
              disabled={!src || error}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (stemsLiveRef.current) {
                  setVolume(value);
                  setMuted(value === 0);
                  return;
                }
                const video = videoRef.current;
                if (!video) return;
                video.volume = value;
                video.muted = value === 0;
              }}
            />
          </span>
          <span className="video-preview-spacer" />
          {selection && (
            <span className="video-preview-selection">
              <span className="video-preview-selection-text">
                <span aria-hidden="true">{formatTimeRange(selection)}</span>
                <span className="sr-only">{t('video.selection', { range: formatTimeRange(selection) })}</span>
              </span>
              <Tooltip content={t('video.clearSelection')}>
                <button
                  type="button"
                  className="mini-icon-btn"
                  aria-label={t('video.clearSelection')}
                  onClick={() => onSelectionChange?.(null)}
                >
                  {Ico.close(12)}
                </button>
              </Tooltip>
            </span>
          )}
          {canComment && onComment && (
            <button
              type="button"
              className="video-preview-comment"
              disabled={!src || error}
              onClick={() => {
                pause();
                onComment(selection ? { start: selection.start, end: selection.end } : { start: now() || time });
              }}
            >
              {Ico.chats(14)}
              <span>{selection ? t('video.commentRange', { range: commentAnchor }) : t('video.commentAt', { time: commentAnchor })}</span>
            </button>
          )}
          {onInsertClip && (
            <button
              type="button"
              className="video-preview-comment"
              disabled={!src || error}
              onClick={() => {
                pause();
                onInsertClip(selection ? { start: selection.start, end: selection.end } : { start: now() || time });
              }}
            >
              {Ico.plus(14)}
              <span>{selection ? t('video.insert.over', { range: commentAnchor }) : t('video.insert.at', { time: commentAnchor })}</span>
            </button>
          )}
          {versions.length > 1 && (
            <span className="video-preview-version">
              <label htmlFor={versionId} className="sr-only">{t('video.version')}</label>
              <select
                id={versionId}
                className="video-preview-select"
                value={version?.file || versions[0].file}
                onChange={(event) => onVersionChange?.(versions.find((v) => v.file === event.target.value) || null)}
              >
                {versions.map((v) => (
                  <option key={v.file} value={v.file}>{versionLabel(v)}</option>
                ))}
              </select>
            </span>
          )}
          <Tooltip content={fullscreen ? t('video.exitFullscreen') : t('video.fullscreen')}>
            <button
              type="button"
              className="video-preview-btn"
              aria-label={fullscreen ? t('video.exitFullscreen') : t('video.fullscreen')}
              onClick={toggleFullscreen}
            >
              {fullscreen ? Ico.fullscreenExit(16) : Ico.fullscreen(16)}
            </button>
          </Tooltip>
        </div>
      </div>
    </div>
  );
}

export default VideoPreview;
