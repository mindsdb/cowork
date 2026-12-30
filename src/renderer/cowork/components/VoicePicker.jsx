// Voice-over voices (ENG-6108): the ▶ that plays a voice's sample, and the
// voice library ("More voices"), the full catalog with search and filters
// for language, accent and gender. The ask_user voice card, the video's
// sound lanes and Settings pick voices with these.
//
// A sample plays through lib/audioPreview: one at a time, app-wide, and only
// from our own API.

import { useEffect, useId, useMemo, useState } from 'react';
import Ico from './Icons';
import { Input, Select, Spinner, Tooltip, RadioGroup, Radio } from './ui';
import Button from './ui/Button';
import { Modal, ModalBody, ModalFooter, ModalHeader, ModalToolbar } from './ui/Modal';
import { playPreview, stopPreview, togglePreview, usePreviewFailed, usePreviewStatus } from '../lib/audioPreview';
import { fetchVoices, filterVoices, voiceFilterChoices, voiceTraits } from '../lib/voiceLibrary';
import { currentLocale, useTranslation } from '../../lib/i18n';

/** A language code ("en") as its name in the app's language; any other label as written. */
export function traitLabel(value) {
  if (!value) return '';
  if (/^[a-z]{2,3}(?:-[a-z0-9]+)?$/i.test(value) && value.length <= 8) {
    try {
      const name = new Intl.DisplayNames([currentLocale()], { type: 'language' }).of(value);
      if (name && name.toLowerCase() !== value.toLowerCase()) return name;
    } catch { /* not a code */ }
  }
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** ▶ / ■ for voice `voiceId`'s sample. Draws nothing without a voice that has one. */
export function VoicePreviewButton({ previewKey, voiceId, name, size = 'md' }) {
  const { t } = useTranslation('chat');
  const status = usePreviewStatus(previewKey);
  if (!voiceId) return null;
  const busy = status === 'playing' || status === 'loading';
  const label = busy ? t('voices.stopSample', { name }) : t('voices.playSample', { name });
  return (
    <Tooltip content={status === 'failed' ? t('voices.sampleFailed') : label}>
      <button
        type="button"
        className={`voice-preview-btn${size === 'sm' ? ' is-sm' : ''}`}
        aria-label={label}
        aria-pressed={busy}
        data-status={status}
        onClick={() => { void togglePreview(previewKey, voiceId); }}
      >
        {status === 'loading' ? <Spinner intervalMs={90} /> : status === 'playing' ? Ico.stop(12) : Ico.play(12)}
      </button>
    </Tooltip>
  );
}

const ANY = '';

/**
 * The full voice list in a dialog. `onPick(voice)` gets the chosen voice;
 * `selectedId` starts picked. The list loads when the dialog opens.
 * `subtitle` says what the pick is for (a voice-over default unless given).
 */
export function VoiceLibraryDialog({ open, onClose, onPick, selectedId = '', busy = false, subtitle = '' }) {
  const { t } = useTranslation('chat');
  const titleId = useId();
  const [voices, setVoices] = useState(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [language, setLanguage] = useState(ANY);
  const [accent, setAccent] = useState(ANY);
  const [gender, setGender] = useState(ANY);
  const [picked, setPicked] = useState(selectedId);
  const [openSeen, setOpenSeen] = useState(open);
  if (openSeen !== open) {
    setOpenSeen(open);
    if (open) setPicked(selectedId);
  }

  useEffect(() => {
    if (!open || voices) return undefined;
    const controller = new AbortController();
    fetchVoices({ signal: controller.signal })
      .then((list) => { if (!controller.signal.aborted) { setVoices(list); setFailed(false); } })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [open, voices]);
  // Closing the dialog stops its sample.
  useEffect(() => (open ? () => stopPreview() : undefined), [open]);

  const choices = useMemo(() => voiceFilterChoices(voices || []), [voices]);
  const shown = useMemo(
    () => filterVoices(voices || [], { query, language, accent, gender }),
    [voices, query, language, accent, gender],
  );
  const pickedVoice = (voices || []).find((v) => v.id === picked) || null;
  const filterOptions = (values, anyLabel) => [
    { value: ANY, label: anyLabel },
    ...values.map((value) => ({ value, label: traitLabel(value) })),
  ];

  return (
    <Modal open={open} onClose={onClose} size="md" labelledBy={titleId} dismissible={!busy}>
      <ModalHeader id={titleId} title={t('voices.libraryTitle')} subtitle={subtitle || t('voices.librarySubtitle')} onClose={onClose} />
      <ModalToolbar>
        <div className="voice-library-filters">
          <Input
            type="search"
            value={query}
            onChange={setQuery}
            placeholder={t('voices.search')}
            aria-label={t('voices.search')}
            leading={Ico.search(14)}
            wrapperClassName="voice-library-search"
          />
          {choices.language.length > 1 && (
            <Select variant="pill" size="sm" label={t('voices.language')} value={language} onValueChange={setLanguage}
              options={filterOptions(choices.language, t('voices.any'))} />
          )}
          {choices.accent.length > 1 && (
            <Select variant="pill" size="sm" label={t('voices.accent')} value={accent} onValueChange={setAccent}
              options={filterOptions(choices.accent, t('voices.any'))} />
          )}
          {choices.gender.length > 1 && (
            <Select variant="pill" size="sm" label={t('voices.gender')} value={gender} onValueChange={setGender}
              options={filterOptions(choices.gender, t('voices.any'))} />
          )}
        </div>
      </ModalToolbar>
      <ModalBody>
        {failed ? (
          <p className="m-0 text-sm text-ink-3" role="alert">{t('voices.loadFailed')}</p>
        ) : !voices ? (
          <p className="m-0 flex items-center gap-2 text-sm text-ink-3"><Spinner intervalMs={90} /> {t('voices.loading')}</p>
        ) : shown.length === 0 ? (
          <p className="m-0 text-sm text-ink-3">{t('voices.none')}</p>
        ) : (
          <VoiceChoices voices={shown} value={picked} onValueChange={setPicked} label={t('voices.libraryTitle')} keyPrefix="library" />
        )}
      </ModalBody>
      <ModalFooter cancel={<Button variant="subtle" onClick={onClose} disabled={busy}>{t('voices.cancel')}</Button>}>
        <Button
          variant="primary"
          disabled={!pickedVoice || busy}
          onClick={() => { if (pickedVoice) onPick?.(pickedVoice); }}
        >
          {pickedVoice ? t('voices.use', { name: pickedVoice.name }) : t('voices.choose')}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

/**
 * Voices as one choice: each a row with its ▶, its name and what it sounds
 * like. `voices`: `{ id, name, traits?, description?, hasSample?, sample? }`:
 * `sample` is the voice id to play when `id` is a choice's value instead.
 *
 * With `previewOnPick` (the ask_user voice card), tapping a row also plays
 * its sample, Space plays the focused one, and Enter calls `onConfirm(id)`:
 * a pick never answers on its own. A row whose sample failed says so, and
 * stays a choice.
 */
export function VoiceChoices({
  voices, value, onValueChange, label, disabled = false, keyPrefix = 'voice', previewOnPick = false, onConfirm,
}) {
  return (
    <RadioGroup value={value} onValueChange={onValueChange} aria-label={label} disabled={disabled} className="voice-choices">
      {voices.map((voice) => (
        <VoiceChoice
          key={voice.id}
          voice={voice}
          previewKey={`${keyPrefix}:${voice.id}`}
          disabled={disabled}
          previewOnPick={previewOnPick}
          onConfirm={onConfirm}
        />
      ))}
    </RadioGroup>
  );
}

function VoiceChoice({ voice, previewKey, disabled, previewOnPick, onConfirm }) {
  const { t } = useTranslation('chat');
  const failed = usePreviewFailed(previewKey);
  const sample = voice.sample ?? (voice.hasSample ? voice.id : '');
  const traits = voice.traits ?? voiceTraits(voice);
  const play = () => { if (sample) void playPreview(previewKey, sample); };
  return (
    <div className="voice-choice">
      <VoicePreviewButton previewKey={previewKey} voiceId={sample} name={voice.name} />
      <Radio
        value={voice.id}
        indicator="end"
        className="voice-choice-radio"
        disabled={disabled}
        {...(previewOnPick ? {
          onClick: (e) => { if (e.detail > 0) play(); },
          onKeyDown: (e) => {
            if (e.key === ' ') play();
            else if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); onConfirm?.(voice.id); }
          },
        } : {})}
      >
        <span className="voice-choice-text">
          <span className="voice-choice-name">{voice.name}</span>
          {traits ? <span className="voice-choice-traits">{traits}</span> : null}
          {failed ? <span className="voice-choice-unavailable">{t('voices.previewUnavailable')}</span> : null}
        </span>
      </Radio>
    </div>
  );
}
