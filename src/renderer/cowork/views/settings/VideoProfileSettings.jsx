// The Video model row in Settings → Agent (ENG-6075), beside the Image model:
// the organization's switch for video generation, the model clips run on
// (from the video models MindsHub lists, `?kind=video`, never a compiled
// default), and the defaults a new clip starts from: duration, ratio,
// resolution and moderation. A short note says that generation is billed per
// second and is not covered by zero data retention.
//
// The server says whether video can be made now and why not
// (`settings.videoAvailability`, the recommended-models answer's `video`):
// switched off, not on MindsHub, no video model, zero data retention on or
// unknown. Each reason is explained here; without that answer (an older
// server) and no video model listed, the row is hidden.

import { useId, useState } from 'react';
import ModelSelect from '../../components/ModelSelect.jsx';
import { Button, Input, Select } from '../../components/ui';
import { Switch } from '../../components/ui/Switch';
import Ico from '../../components/Icons';
import { ClipDialog } from '../../components/artifact/video/ClipDialog';
import { Section } from './settingsLayout';
import {
  buildModelOptions, resolveModelPickerValue, resolveVideoModel, videoProfileOf,
  VIDEO_DURATION_MAX, VIDEO_DURATION_MIN, VIDEO_MODERATION, VIDEO_RATIOS, VIDEO_RESOLUTIONS,
} from '../../lib/settingsTransform';
import { useTranslation } from '../../../lib/i18n';

const fieldLabel = (text) => <span className="text-xs font-bold text-ink tracking-[0.02em]">{text}</span>;
// The reasons the server gives, each with a sentence of its own here.
const REASONS = new Set(['video_disabled', 'not_on_mindshub', 'no_video_model', 'zdr_restricted', 'zdr_unknown']);
// What the settings save for each profile field.
const PROFILE_KEYS = { duration: 'videoDuration', ratio: 'videoRatio', resolution: 'videoResolution', moderation: 'videoModeration' };

export default function VideoProfileSettings({
  settings,
  setSetting,
  // An org runs on its managed MindsHub and has no providers to point at.
  orgMode = false,
  // MindsHub is connected, so an empty list means it offers no video model.
  mindsConnected = false,
  // A member of an organization: the org's switch is an admin's.
  orgReadOnly = false,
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
  const availability = settings.videoAvailability || null;
  const reason = REASONS.has(availability?.reason) ? availability.reason : null;
  const title = t('agent.roles.video');
  const subtitle = t('agent.roles.videoSubtitle');

  if (!availability && models.length === 0) {
    if (orgMode || mindsConnected) return null;
    return (
      <Section title={title} subtitle={subtitle}>
        <div className="text-sm text-ink-3">{t('agent.video.reasons.not_on_mindshub')}</div>
      </Section>
    );
  }

  const enabled = settings.videoGenerationEnabled !== false;
  const orgSwitch = (
    <div className="flex items-center gap-2">
      <Switch
        checked={enabled}
        onCheckedChange={(on) => setSetting('videoGenerationEnabled', on)}
        disabled={orgReadOnly}
        aria-label={t('agent.video.enabled')}
      />
      <span className="text-sm text-ink" aria-hidden="true">{t('agent.video.enabled')}</span>
    </div>
  );
  const explained = (key) => (
    <Section title={title} subtitle={subtitle}>
      <div className="grid gap-2" data-testid="video-profile-settings">
        {orgSwitch}
        <div className="text-sm text-ink-3" role="note">{t(`agent.video.reasons.${key}`)}</div>
      </div>
    </Section>
  );
  // Off by the switch: nothing more to set until it's on again.
  if (!enabled || reason === 'video_disabled') return explained('video_disabled');
  if (reason === 'not_on_mindshub' || reason === 'zdr_restricted') return explained(reason);
  if (models.length === 0) return explained('no_video_model');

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
  const profile = videoProfileOf(settings);
  const setProfile = (key, value) => setSetting(PROFILE_KEYS[key], value);

  return (
    <Section title={title} subtitle={subtitle}>
      <div className="grid gap-2.5" data-testid="video-profile-settings">
        {orgSwitch}
        {reason === 'zdr_unknown' && (
          <div className="text-sm text-ink-3" role="note">{t('agent.video.reasons.zdr_unknown')}</div>
        )}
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
                const value = Math.round(Number(text));
                if (text !== '' && Number.isFinite(value)) {
                  setProfile('duration', Math.min(VIDEO_DURATION_MAX, Math.max(VIDEO_DURATION_MIN, value)));
                }
              }}
            />
          </label>
          <div className="grid gap-1">
            {fieldLabel(t('agent.video.ratio'))}
            <Select
              value={profile.ratio}
              onValueChange={(ratio) => setProfile('ratio', ratio)}
              ariaLabel={t('agent.video.ratio')}
              options={VIDEO_RATIOS.map((ratio) => ({ value: ratio, label: ratio }))}
            />
          </div>
          <div className="grid gap-1">
            {fieldLabel(t('agent.video.resolution'))}
            <Select
              value={profile.resolution}
              onValueChange={(resolution) => setProfile('resolution', resolution)}
              disabled={VIDEO_RESOLUTIONS.length < 2}
              ariaLabel={t('agent.video.resolution')}
              options={VIDEO_RESOLUTIONS.map((value) => ({ value, label: value }))}
            />
          </div>
          <div className="grid gap-1">
            {fieldLabel(t('agent.video.moderation'))}
            <Select
              value={profile.moderation}
              onValueChange={(moderation) => setProfile('moderation', moderation)}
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
        {availability?.available && (
          <div>
            <Button size="sm" onClick={() => setTrying(true)}>
              {Ico.play(14)}
              {t('agent.video.tryIt')}
            </Button>
          </div>
        )}
        <ClipDialog open={trying} onClose={() => setTrying(false)} profile={profile} orgMode={orgMode} />
      </div>
    </Section>
  );
}
