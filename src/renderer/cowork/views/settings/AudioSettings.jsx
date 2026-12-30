// Music and voice-over in Settings → Agent (ENG-6108), under "Show more" with
// the image and video models: the switch for generated audio, the model
// music runs on (MindsHub's audio models, never a compiled default),
// and the default voice-over voice, with its ▶ and the voice library to
// change it.
//
// The server says whether generated audio can be made (`settings.audioAvailability`,
// the recommended-models answer's `audio`). Without that answer (an older
// server) and no audio model listed, both rows stay hidden.
//
// `audioModels` holds every audio role's models; the music picker leaves out
// the ones the server says speak voice-overs or make sound effects
// (`audio.models`), so it never offers a model that can't make music.

import { useEffect, useState } from 'react';
import ModelSelect from '../../components/ModelSelect.jsx';
import { Button } from '../../components/ui';
import { Switch } from '../../components/ui/Switch';
import { VoiceLibraryDialog, VoicePreviewButton } from '../../components/VoicePicker';
import { Section } from './settingsLayout';
import { buildModelOptions, resolveModelPickerValue, resolveVideoModel } from '../../lib/settingsTransform';
import { fetchVoices, voiceTraits } from '../../lib/voiceLibrary';
import { useTranslation } from '../../../lib/i18n';

const fieldLabel = (text) => <span className="text-xs font-bold text-ink tracking-[0.02em]">{text}</span>;

export default function AudioSettings({ settings, setSetting, orgReadOnly = false, onOpenChange, loading = false, lockedHint = null }) {
  const { t } = useTranslation('settings');
  const availability = settings.audioAvailability || null;
  const others = new Set([availability?.models?.voiceover, availability?.models?.sound_effects].filter(Boolean));
  const allModels = Array.isArray(settings.audioModels) ? settings.audioModels : [];
  const models = allModels.filter((id) => !others.has(id) || id === availability?.models?.music);
  if (!availability && allModels.length === 0) return null;
  const available = availability ? availability.available !== false : true;

  const enabled = settings.musicGenerationEnabled !== false;
  // The same rule as the video model (no compiled default).
  const curModel = resolveVideoModel(settings.musicModel, { catalogDefault: settings.musicModelDefault, models });
  const { showStalePin, selectValue } = resolveModelPickerValue(curModel, models, false);
  const modelOptions = buildModelOptions(
    curModel, models, false, showStalePin, settings.modelEnabled || {},
    settings.modelLabels || {},
    {
      modelProviders: settings.modelProviders,
      modelFamilies: settings.modelFamilies,
      modelDisabledReasons: settings.modelDisabledReasons,
      modelCoveredByTier: settings.modelCoveredByTier,
    },
  );

  return (
    <>
      <Section title={t('agent.roles.music')} subtitle={t('agent.roles.musicSubtitle')}>
        <div className="grid gap-2.5" data-testid="music-settings">
          <div className="flex items-center gap-2">
            <Switch
              checked={enabled}
              onCheckedChange={(on) => setSetting('musicGenerationEnabled', on)}
              disabled={orgReadOnly}
              aria-label={t('agent.music.enabled')}
            />
            <span className="text-sm text-ink" aria-hidden="true">{t('agent.music.enabled')}</span>
          </div>
          {!available ? (
            <div className="text-sm text-ink-3" role="note">{t('agent.music.unavailable')}</div>
          ) : enabled && models.length > 0 ? (
            <>
              <label className="grid gap-1">
                {fieldLabel(t('agent.modelLabel'))}
                <ModelSelect
                  value={selectValue}
                  onValueChange={(next) => setSetting('musicModel', next)}
                  onOpenChange={onOpenChange}
                  loading={loading}
                  title={t('agent.music.modelHint')}
                  options={modelOptions}
                />
              </label>
              {lockedHint?.(curModel)}
            </>
          ) : null}
        </div>
      </Section>
      {available && (
        <DefaultVoiceRow
          value={settings.voiceoverVoiceId || ''}
          name={settings.voiceoverVoiceName || ''}
          onChange={(voice) => { setSetting('voiceoverVoiceId', voice.id); setSetting('voiceoverVoiceName', voice.name || ''); }}
        />
      )}
    </>
  );
}

/** The default voice-over voice: its name and ▶, and Change, which opens the library. */
function DefaultVoiceRow({ value, name, onChange }) {
  const { t } = useTranslation('settings');
  const [voices, setVoices] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetchVoices({ signal: controller.signal })
      .then((list) => { if (!controller.signal.aborted) setVoices(list); })
      .catch(() => { if (!controller.signal.aborted) setVoices([]); });
    return () => controller.abort();
  }, []);
  const voice = (voices || []).find((v) => v.id === value) || null;
  return (
    <Section title={t('agent.roles.voiceover')} subtitle={t('agent.roles.voiceoverSubtitle')}>
      <div className="flex items-center gap-2" data-testid="voiceover-settings">
        {voice && <VoicePreviewButton previewKey={`settings:${voice.id}`} voiceId={voice.hasSample ? voice.id : ''} name={voice.name} />}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm text-ink">{voice?.name || (value && name) || t('agent.voiceover.automatic')}</span>
          {voice && voiceTraits(voice) ? <span className="text-xs text-ink-4">{voiceTraits(voice)}</span> : null}
        </span>
        <Button size="sm" variant="subtle" onClick={() => setOpen(true)}>{t('agent.voiceover.change')}</Button>
      </div>
      <VoiceLibraryDialog
        open={open}
        onClose={() => setOpen(false)}
        selectedId={value}
        onPick={(picked) => { setOpen(false); onChange(picked); }}
      />
    </Section>
  );
}
