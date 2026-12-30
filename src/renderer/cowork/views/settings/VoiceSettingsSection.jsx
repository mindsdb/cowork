import { useState } from 'react';
import { Section, SettingsGroup } from './settingsLayout';
import { Switch } from '../../components/ui/Switch';
import Select from '../../components/ui/Select';
import Button from '../../components/ui/Button';
import { ToggleGroup } from '../../components/ui/ToggleGroup';
import { VoiceLibraryDialog, VoicePreviewButton } from '../../components/VoicePicker';
import { VOICES, activeElevenLabsVoice, setVoicePrefs, useElevenLabsVoices, useVoicePrefs } from '../../lib/voice/voicePrefs';
import { trackSettingsChanged } from '../../lib/analytics';
import i18n, { useTranslation } from '../../../lib/i18n';

/* Settings > Voice (ENG-4138, prototype): the voice agent on or off, and the
   voice it speaks in. Saved on this device as soon as it changes, not with the
   form (lib/voice/voicePrefs.js): a new voice is heard at once, as a short
   line, or on the call that is running.

   With ElevenLabs voices listed (ENG-6109: MindsHub audio available), the
   voice is picked in two groups: GPT-Live's own voices, or an ElevenLabs voice
   that speaks GPT-Live's words, with its sample and the voice library. */

export function voiceAgentHelp(agentLabel) {
  return i18n.t('settings:voice.agentHelp', { agent: agentLabel });
}

/* Under zero data retention (`zdr`) voice calls don't run: the switch shows off and locked.
   `zdrUnknown`: ZDR couldn't be read, so the line doesn't name it. */
/* `floating`: the desktop app, where a call's widgets can open in windows of their own. */
export default function VoiceSettingsSection({ agentLabel = 'Anton', zdr = false, zdrUnknown = false, floating = false }) {
  const prefs = useVoicePrefs();
  const { t } = useTranslation('settings');
  return (
    <SettingsGroup title={t('voice.title')}>
      <Section title={t('voice.agentTitle')} subtitle={zdr ? t(zdrUnknown ? 'zdrUnknownSubtitle' : 'voice.zdrSubtitle') : voiceAgentHelp(agentLabel)}>
        <Switch
          checked={!zdr && prefs.enabled}
          disabled={zdr}
          onCheckedChange={(on) => {
            setVoicePrefs({ enabled: on });
            trackSettingsChanged('agent', ['voiceAgent']);
          }}
          aria-label={t('voice.agentTitle')}
        />
      </Section>
      {!zdr && prefs.enabled && (
        <Section title={t('voice.voiceTitle')} subtitle={t('voice.voiceHelp', { agent: agentLabel })}>
          <CallVoicePicker prefs={prefs} />
        </Section>
      )}
      {!zdr && prefs.enabled && floating && (
        <Section title={t('voice.floatingTitle')} subtitle={t('voice.floatingHelp')}>
          <Switch
            checked={prefs.floatingWidgets}
            onCheckedChange={(on) => {
              setVoicePrefs({ floatingWidgets: on });
              trackSettingsChanged('agent', ['floatingWidgets']);
            }}
            aria-label={t('voice.floatingTitle')}
          />
        </Section>
      )}
    </SettingsGroup>
  );
}

/** GPT-Live's voices, the Select as before; with ElevenLabs voices listed, the two groups. */
function CallVoicePicker({ prefs }) {
  const { t } = useTranslation('settings');
  const eleven = useElevenLabsVoices();
  const [library, setLibrary] = useState(false);
  const active = activeElevenLabsVoice(prefs);
  const pickGpt = (voice) => {
    if (voice !== prefs.voice || active) trackSettingsChanged('agent', ['voice']);
    setVoicePrefs({ voice, elevenlabs: null });
  };
  const pickEleven = (voice) => {
    if (voice.id !== active?.id) trackSettingsChanged('agent', ['voice']);
    setVoicePrefs({ elevenlabs: { id: voice.id, name: voice.name } });
  };
  const gptSelect = (
    <Select
      value={prefs.voice}
      onValueChange={pickGpt}
      options={VOICES.map((v) => ({ value: v.value, label: v.label, description: v.accent }))}
      ariaLabel={t('voice.voiceTitle')}
      size="sm"
      minWidth={160}
      menuMinWidth={220}
    />
  );
  if (!eleven.voices.length) return gptSelect;
  // The ElevenLabs voice shown: the one picked, else the remembered voice-over voice, else the first listed.
  const listed = (id) => eleven.voices.find((v) => v.id === id) || null;
  const shown = (active && listed(active.id)) || (eleven.remembered && listed(eleven.remembered.id)) || eleven.voices[0];
  return (
    <div className="grid justify-items-end gap-2" data-testid="call-voice-picker">
      <ToggleGroup
        size="sm"
        aria-label={t('voice.voiceTitle')}
        value={active ? 'elevenlabs' : 'gpt'}
        onValueChange={(group) => (group === 'gpt' ? pickGpt(prefs.voice) : pickEleven(shown))}
        options={[{ value: 'gpt', label: t('voice.groups.gptLive') }, { value: 'elevenlabs', label: t('voice.groups.elevenlabs') }]}
      />
      {active ? (
        <div className="flex items-center gap-2">
          <VoicePreviewButton previewKey={`call:${shown.id}`} voiceId={shown.hasSample ? shown.id : ''} name={shown.name} size="sm" />
          <span className="text-sm text-ink">{shown.name}</span>
          <Button size="sm" variant="subtle" onClick={() => setLibrary(true)}>{t('voice.change')}</Button>
        </div>
      ) : gptSelect}
      <VoiceLibraryDialog
        open={library}
        onClose={() => setLibrary(false)}
        selectedId={shown.id}
        subtitle={t('voice.librarySubtitle')}
        onPick={(voice) => { setLibrary(false); pickEleven(voice); }}
      />
    </div>
  );
}
