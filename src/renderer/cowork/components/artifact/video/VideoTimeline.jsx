// The video preview's timeline (ENG-6072): comment markers above the track,
// the track itself (a slider: click to seek, drag the playhead to scrub, drag
// anywhere else to select a range), and the scenes from the video's sidecar
// below it, each named on hover.
//
// The track is the keyboard's way in: the player's shortcuts (on the controls
// around it) work on it, and
// its value says the time and the scene playing. Scene marks are for the
// pointer (PageUp and PageDown on the track move between scenes); comment
// markers are buttons, each saying when it is and what it says.

import { useRef, useState } from 'react';
import { Tooltip } from '../../ui';
import { useTranslation } from '../../../../lib/i18n';
import { formatTimeRange, formatVideoTime, sceneAt, spokenTimeRange } from '../../../lib/videoTime';

// A pointer that moved less than this between down and up clicked.
const DRAG_PX = 4;
// A press this close to the playhead grabs it.
const PLAYHEAD_GRAB_PX = 10;

const pct = (value, duration) => `${duration > 0 ? Math.min(100, Math.max(0, (value / duration) * 100)) : 0}%`;

export function VideoTimeline({
  time,
  duration,
  scenes = [],
  markers = [],
  selection = null,
  onSeek,
  onScrub,
  onSelect,
  onMarker,
}) {
  const { t } = useTranslation('artifacts');
  const trackRef = useRef(null);
  // The press under way: where it began, and whether it grabbed the playhead.
  const pressRef = useRef(null);
  const [draft, setDraft] = useState(null);

  const timeAtX = (clientX) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || !rect.width || !(duration > 0)) return 0;
    return Math.min(duration, Math.max(0, ((clientX - rect.left) / rect.width) * duration));
  };
  const playheadX = () => {
    const rect = trackRef.current?.getBoundingClientRect();
    return rect && duration > 0 ? rect.left + (time / duration) * rect.width : -Infinity;
  };

  const scene = sceneAt(time, scenes);
  const valueText = scene?.label
    ? t('video.timelineValueScene', { time: formatVideoTime(time), duration: formatVideoTime(duration), scene: scene.label })
    : t('video.timelineValue', { time: formatVideoTime(time), duration: formatVideoTime(duration) });
  const shown = draft || selection;

  return (
    <div className="video-timeline">
      {markers.length > 0 && (
        <div className="video-timeline-markers" role="group" aria-label={t('video.markers')}>
          {markers.map((marker) => {
            const range = Number.isFinite(marker.anchor.end);
            const label = t('video.markerLabel', { when: spokenTimeRange(marker.anchor), text: marker.text || '' });
            return (
              <Tooltip key={marker.id} content={`${formatTimeRange(marker.anchor)} · ${marker.text || ''}`}>
                <button
                  type="button"
                  className={`video-timeline-marker${range ? ' is-range' : ''}${marker.resolved ? ' is-resolved' : ''}`}
                  style={{
                    left: pct(marker.anchor.start, duration),
                    ...(range ? { width: `calc(${pct(marker.anchor.end - marker.anchor.start, duration)} + 2px)` } : {}),
                  }}
                  aria-label={label}
                  data-marker-id={marker.id}
                  onClick={() => onMarker?.(marker)}
                />
              </Tooltip>
            );
          })}
        </div>
      )}
      <div
        ref={trackRef}
        className="video-timeline-track"
        role="slider"
        tabIndex={0}
        aria-label={t('video.timeline')}
        aria-valuemin={0}
        aria-valuemax={Math.round(duration || 0)}
        aria-valuenow={Math.round(time || 0)}
        aria-valuetext={valueText}
        aria-keyshortcuts="Space ArrowLeft ArrowRight J K L , . I O Escape PageUp PageDown Home End"
        onPointerDown={(event) => {
          if (event.button !== 0 || !(duration > 0)) return;
          event.currentTarget.setPointerCapture?.(event.pointerId);
          const scrub = Math.abs(event.clientX - playheadX()) <= PLAYHEAD_GRAB_PX;
          pressRef.current = { x: event.clientX, start: timeAtX(event.clientX), scrub, moved: false };
          if (scrub) onScrub?.(timeAtX(event.clientX));
        }}
        onPointerMove={(event) => {
          const press = pressRef.current;
          if (!press) return;
          if (!press.moved && Math.abs(event.clientX - press.x) < DRAG_PX) return;
          press.moved = true;
          const at = timeAtX(event.clientX);
          if (press.scrub) onScrub?.(at);
          else setDraft({ start: Math.min(press.start, at), end: Math.max(press.start, at) });
        }}
        onPointerUp={(event) => {
          const press = pressRef.current;
          pressRef.current = null;
          if (!press) return;
          const at = timeAtX(event.clientX);
          if (press.scrub) onSeek?.(at);
          else if (press.moved) {
            setDraft(null);
            onSelect?.({ start: Math.min(press.start, at), end: Math.max(press.start, at) });
          } else onSeek?.(at);
        }}
        onPointerCancel={() => { pressRef.current = null; setDraft(null); }}
      >
        <div className="video-timeline-rail" aria-hidden="true">
          <div className="video-timeline-progress" style={{ width: pct(time, duration) }} />
          {shown && (
            <div
              className="video-timeline-selection"
              style={{ left: pct(shown.start, duration), width: pct(shown.end - shown.start, duration) }}
            />
          )}
          {scenes.slice(1).map((s) => (
            <span key={s.id} className="video-timeline-cut" style={{ left: pct(s.start, duration) }} />
          ))}
        </div>
        <div className="video-timeline-playhead" style={{ left: pct(time, duration) }} aria-hidden="true" />
      </div>
      {scenes.length > 0 && (
        <div className="video-timeline-scenes" aria-hidden="true">
          {scenes.map((s) => (
            <Tooltip key={s.id} content={`${s.label || s.id} · ${formatTimeRange(s)}`}>
              <button
                type="button"
                tabIndex={-1}
                className={`video-timeline-scene${scene?.id === s.id ? ' is-current' : ''}`}
                style={{ left: pct(s.start, duration), width: pct(s.end - s.start, duration) }}
                data-scene-id={s.id}
                aria-label={t('video.sceneLabel', { label: s.label || s.id, range: formatTimeRange(s) })}
                onClick={() => onSeek?.(s.start)}
              >
                <span className="video-timeline-scene-label">{s.label}</span>
              </button>
            </Tooltip>
          ))}
        </div>
      )}
    </div>
  );
}
