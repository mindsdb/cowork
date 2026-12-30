// The video preview's sound lanes (ENG-6108): a thin lane under the timeline
// for each track the video's sidecar lists (music, voice-over, effects).
//
//   ♪ Music   ▁▂▃▅▃▂▁▂▃▅▆▅▃▂▁        [●] ···
//   🎙 Voice   ▭▭▭  ▭▭▭▭▭   ▭▭▭       [●] ···
//
// A lane's name narrows the change bar's scope to its track. Its switch mutes
// the track in the preview at once (the stems play beside the video), and an
// Apply chip asks for that mix as an audio-only remix. The ··· menu asks for a
// new music track or another voice, and sets the volume (and the voice's
// speed) for the next Apply. A voice-over line opens with its words, which
// can be changed and re-spoken alone. A track the video lacks is a quiet
// "+ Music" or "+ Voice-over".

import { useId, useState } from 'react';
import Ico from '../../Icons';
import { Menu, Tooltip } from '../../ui';
import Button from '../../ui/Button';
import { Switch } from '../../ui/Switch';
import { Textarea } from '../../ui/Input';
import { VoiceLibraryDialog } from '../../VoicePicker';
import { useTranslation } from '../../../../lib/i18n';
import { formatTimeRange, spokenTimeRange } from '../../../lib/videoTime';
import { mixChanges, SOUND_TRACKS } from '../../../lib/videoSound';

const pct = (value, duration) => `${duration > 0 ? Math.min(100, Math.max(0, (value / duration) * 100)) : 0}%`;
const VOLUMES = [1, 0.75, 0.5, 0.25];
const SPEEDS = [0.9, 1, 1.1, 1.2];
const ICONS = { music: () => '♪', voice: () => Ico.mic(12), sfx: () => '✦' };

export function SoundLanes({
  audio,
  mix,
  onMix,
  duration = 0,
  // Whether the stems play beside the video, so a switch mutes at once.
  live = false,
  track = '',
  onTrack,
  // `(kind, data)`: sends a lane's change request. Absent: no requests (read-only).
  onRequest = null,
  // The sidecar speaks of sound, so a missing track can be added.
  offersAdd = false,
  onSeek,
}) {
  const { t } = useTranslation('artifacts');
  const [line, setLine] = useState(null);
  const [mood, setMood] = useState(null);
  const [voicePicker, setVoicePicker] = useState(false);
  const moodId = useId();
  const tracks = SOUND_TRACKS.filter((name) => audio?.[name]);
  const missing = ['music', 'voice'].filter((name) => !audio?.[name]);
  const changes = mixChanges(audio, mix);
  if (!tracks.length && !(offersAdd && onRequest)) return null;

  const trackName = (name) => t(`video.sound.trackNames.${name}`);
  const menuFor = (name) => {
    const lane = mix[name] || {};
    const check = (on) => (on ? Ico.check(14) : <span className="inline-block w-[14px]" />);
    const volume = {
      label: t('video.sound.volume'),
      submenu: VOLUMES.map((value) => ({
        icon: check(Math.abs((lane.volume ?? 1) - value) < 0.01),
        label: t('video.sound.percent', { percent: Math.round(value * 100) }),
        onClick: () => onMix(name, { volume: value }),
      })),
    };
    if (name === 'music') {
      return [
        ...(onRequest ? [
          { label: t('video.sound.newTrack'), onClick: () => setMood('') },
          audio.music.source === 'generated'
            ? { label: t('video.sound.useSimple'), onClick: () => onRequest('musicSource', { source: 'synth' }) }
            : { label: t('video.sound.useGenerated'), onClick: () => onRequest('musicSource', { source: 'generated' }) },
          { divider: true },
        ] : []),
        volume,
      ];
    }
    if (name === 'voice') {
      return [
        ...(onRequest ? [{ label: t('video.sound.changeVoice'), onClick: () => setVoicePicker(true) }, { divider: true }] : []),
        {
          label: t('video.sound.speed'),
          submenu: SPEEDS.map((value) => ({
            icon: check(Math.abs((lane.speed ?? 1) - value) < 0.01),
            label: t('video.sound.speedValue', { speed: value }),
            onClick: () => onMix(name, { speed: value }),
          })),
        },
        volume,
      ];
    }
    return [volume];
  };

  return (
    <div className="sound-lanes" role="group" aria-label={t('video.sound.lanes')}>
      {tracks.map((name) => {
        const lane = mix[name] || { on: true };
        const picked = track === name;
        return (
          <div key={name} className={`sound-lane${lane.on ? '' : ' is-off'}${picked ? ' is-picked' : ''}`} data-track={name}>
            <Tooltip content={picked ? t('video.sound.unpick', { track: trackName(name) }) : t('video.sound.pick', { track: trackName(name) })}>
              <button
                type="button"
                className="sound-lane-name"
                aria-pressed={picked}
                onClick={() => onTrack?.(picked ? '' : name)}
              >
                <span aria-hidden="true" className="sound-lane-icon">{ICONS[name]()}</span> {trackName(name)}
              </button>
            </Tooltip>
            <div className="sound-lane-bar">
              {name === 'voice' && audio.voice.lines.length ? audio.voice.lines.map((l, index) => (
                <button
                  key={`${l.start}-${index}`}
                  type="button"
                  className="sound-lane-line"
                  style={{ left: pct(l.start, duration), width: pct(l.end - l.start, duration) }}
                  aria-label={t('video.sound.lineLabel', { when: spokenTimeRange(l), text: l.text })}
                  onClick={() => { onSeek?.(l.start); setLine({ ...l, draft: l.text }); }}
                />
              )) : <span className="sound-lane-fill" aria-hidden="true" />}
            </div>
            <Switch
              size="sm"
              checked={lane.on}
              disabled={!live}
              onCheckedChange={(on) => onMix(name, { on })}
              aria-label={t('video.sound.inMix', { track: trackName(name) })}
            />
            <Menu
              ariaLabel={t('video.sound.options', { track: trackName(name) })}
              trigger={(
                <button type="button" className="mini-icon-btn" aria-label={t('video.sound.options', { track: trackName(name) })}>
                  {Ico.more(14)}
                </button>
              )}
              items={menuFor(name)}
            />
          </div>
        );
      })}
      {(changes.length > 0 && onRequest) || (offersAdd && onRequest && missing.length > 0) ? (
        <div className="sound-lanes-foot">
          {offersAdd && onRequest && missing.map((name) => (
            <button key={name} type="button" className="sound-add" onClick={() => onRequest('add', { track: name })}>
              {Ico.plus(12)} {t(`video.sound.add.${name}`)}
            </button>
          ))}
          <span className="video-preview-spacer" />
          {changes.length > 0 && onRequest && (
            <button type="button" className="sound-apply" onClick={() => onRequest('apply', { changes })}>
              {t('video.sound.apply')}
            </button>
          )}
        </div>
      ) : null}
      {mood !== null && (
        <form
          className="sound-lane-edit"
          onSubmit={(event) => { event.preventDefault(); onRequest?.('newMusic', { mood }); setMood(null); }}
        >
          <label htmlFor={moodId} className="sound-lane-edit-label">{t('video.sound.moodLabel')}</label>
          <Textarea id={moodId} rows={2} value={mood} onChange={setMood} placeholder={t('video.sound.moodPlaceholder')} />
          <div className="sound-lane-edit-actions">
            <Button size="sm" variant="subtle" type="button" onClick={() => setMood(null)}>{t('video.sound.cancel')}</Button>
            <Button size="sm" variant="primary" type="submit">{t('video.sound.makeTrack')}</Button>
          </div>
        </form>
      )}
      {line && (
        <form
          className="sound-lane-edit"
          onSubmit={(event) => {
            event.preventDefault();
            if (line.draft.trim() && line.draft.trim() !== line.text) onRequest?.('line', { start: line.start, end: line.end, text: line.draft });
            setLine(null);
          }}
        >
          <label htmlFor={moodId} className="sound-lane-edit-label">
            {t('video.sound.lineTitle', { range: formatTimeRange(line) })}
          </label>
          <Textarea
            id={moodId}
            rows={2}
            value={line.draft}
            readOnly={!onRequest}
            onChange={(draft) => setLine((prev) => ({ ...prev, draft }))}
          />
          <div className="sound-lane-edit-actions">
            <Button size="sm" variant="subtle" type="button" onClick={() => setLine(null)}>{t('video.sound.cancel')}</Button>
            {onRequest && (
              <Button size="sm" variant="primary" type="submit" disabled={!line.draft.trim() || line.draft.trim() === line.text}>
                {t('video.sound.respeak')}
              </Button>
            )}
          </div>
        </form>
      )}
      <VoiceLibraryDialog
        open={voicePicker}
        onClose={() => setVoicePicker(false)}
        selectedId={audio?.voice?.voice?.id || ''}
        onPick={(voice) => { setVoicePicker(false); onRequest?.('voice', { id: voice.id, name: voice.name }); }}
      />
    </div>
  );
}

export default SoundLanes;
