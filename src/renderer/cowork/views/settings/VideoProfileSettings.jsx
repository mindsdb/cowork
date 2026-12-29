// The Video model row in Settings → Agent models (ENG-6075), beside the Image
// model: the model video generation runs on, from the video models the
// person's providers list (never a compiled default), and the defaults a new
// clip starts from: duration, ratio, resolution and moderation. A short note
// says that generation is billed per second and is not covered by zero data
// retention.
//
// Nothing to pick (no provider lists a video model) hides the row, except
// outside an org with MindsHub not connected, where it says how to get one.
// Under zero data retention it explains that video generation is off.

import { useId, useState } from 'react';
import ModelSelect from '../../components/ModelSelect.jsx';
import { Button, Input, Select } from '../../components/ui';
import Ico from '../../components/Icons';
import { ClipDialog } from '../../components/artifact/video/ClipDialog';
import { Section } from './settingsLayout';
import {
  buildModelOptions, normalizeVideoProfile, resolveModelPickerValue, resolveVideoModel,
  VIDEO_DURATION_MAX, VIDEO_DURATION_MIN, VIDEO_MODERATION, VIDEO_RATIOS, VIDEO_RESOLUTIONS,
} from '../../lib/settingsTransform';
import { useTranslation } from '../../../lib/i18n';

const fieldLabel = (text) => <span className="text-xs font-bold text-ink tracking-[0.02em]">{text}</span>;

export default function VideoProfileSettings({
  settings,
  setSetting,
  // An org runs on its managed MindsHub and has no providers to point at.
  orgMode = false,
  // MindsHub is connected, so an empty list means it offers no video model.
  mindsConnected = false,
  // The organization requires zero data retention, which video generation can't keep.
  zdr = false,
  onOpenChange,
  loading = false,
  // `(model) => element | null`: the hint for a model the person can't use now.
  lockedHint = null,
}) {
  const { t } = useTranslation('settings');
  const [trying, setTrying] = useState(false);
  const durationId = useId();
  const noteId = useId();
  const models = Array.isArray(settings.videoModels) ? settings.videoModels : [];
  const title = t('agent.roles.video');
  const subtitle = t('agent.roles.videoSubtitle');

  if (zdr) {
    return (
      <Section title={title} subtitle={subtitle}>
        <div className="text-sm text-ink-3" role="note">{t('agent.video.zdrOff')}</div>
      </Section>
    );
  }
  if (models.length === 0) {
    if (orgMode || mindsConnected) return null;
    return (
      <Section title={title} subtitle={subtitle}>
        <div className="text-sm text-ink-3">{t('agent.video.needsProvider')}</div>
      </Section>
    );
  }

  const curModel = resolveVideoModel(settings.videoModel, { catalogDefault: settings.videoModelDefault, models });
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
  const profile = normalizeVideoProfile(settings.videoProfile);
  const setProfile = (patch) => setSetting('videoProfile', { ...profile, ...patch });

  return (
    <Section title={title} subtitle={subtitle}>
      <div className="grid gap-2.5" data-testid="video-profile-settings">
        <label className="grid gap-1">
          {fieldLabel(t('agent.modelLabel'))}
          <ModelSelect
            value={selectValue}
            onValueChange={(next) => setSetting('videoModel', next)}
            onOpenChange={onOpenChange}
            loading={loading}
            title={t('agent.video.modelHint')}
            options={modelOptions}
          />
        </label>
        {lockedHint?.(curModel)}
        <div className="grid grid-cols-2 gap-2">
          <label className="grid gap-1" htmlFor={durationId}>
            {fieldLabel(t('agent.video.duration'))}
            <Input
              id={durationId}
              type="number"
              inputMode="numeric"
              min={VIDEO_DURATION_MIN}
              max={VIDEO_DURATION_MAX}
              step={1}
              value={String(profile.duration)}
              aria-describedby={noteId}
              onChange={(text) => {
                const value = Number(text);
                if (Number.isFinite(value) && text !== '') setProfile({ duration: value });
              }}
              onBlur={() => setProfile({ duration: profile.duration })}
            />
          </label>
          <div className="grid gap-1">
            {fieldLabel(t('agent.video.ratio'))}
            <Select
              value={profile.ratio}
              onValueChange={(ratio) => setProfile({ ratio })}
              ariaLabel={t('agent.video.ratio')}
              options={VIDEO_RATIOS.map((ratio) => ({ value: ratio, label: ratio }))}
            />
          </div>
          <div className="grid gap-1">
            {fieldLabel(t('agent.video.resolution'))}
            <Select
              value={profile.resolution}
              onValueChange={(resolution) => setProfile({ resolution })}
              disabled={VIDEO_RESOLUTIONS.length < 2}
              ariaLabel={t('agent.video.resolution')}
              options={VIDEO_RESOLUTIONS.map((value) => ({ value, label: value }))}
            />
          </div>
          <div className="grid gap-1">
            {fieldLabel(t('agent.video.moderation'))}
            <Select
              value={profile.moderation}
              onValueChange={(moderation) => setProfile({ moderation })}
              ariaLabel={t('agent.video.moderation')}
              options={VIDEO_MODERATION.map((value) => ({ value, label: t(`agent.video.moderationLevels.${value}`) }))}
            />
          </div>
        </div>
        <div id={noteId} className="text-sm text-ink-3">
          {t('agent.video.durationHint', { min: VIDEO_DURATION_MIN, max: VIDEO_DURATION_MAX })}
          {' '}
          {t('agent.video.costNote')}
        </div>
        {/* A clip from here, to try the model and the defaults. */}
        <div>
          <Button size="sm" onClick={() => setTrying(true)}>
            {Ico.play(14)}
            {t('agent.video.tryIt')}
          </Button>
        </div>
        <ClipDialog open={trying} onClose={() => setTrying(false)} profile={profile} orgMode={orgMode} />
      </div>
    </Section>
  );
}
