import { Section, SettingsGroup } from './settingsLayout';
import { Switch } from '../../components/ui/Switch';
import Select from '../../components/ui/Select';
import { VOICES, setVoicePrefs, useVoicePrefs } from '../../lib/voice/voicePrefs';
import { trackSettingsChanged } from '../../lib/analytics';
import i18n, { useTranslation } from '../../../lib/i18n';

/* Settings > Voice (ENG-4138, prototype): the voice agent on or off, and the
   voice it speaks in. Saved on this device as soon as it changes, not with the
   form (lib/voice/voicePrefs.js): a new voice is heard at once, as a short
   line, or on the call that is running. */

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
          <Select
            value={prefs.voice}
            onValueChange={(voice) => {
              if (voice !== prefs.voice) trackSettingsChanged('agent', ['voice']);
              setVoicePrefs({ voice });
            }}
            options={VOICES.map((v) => ({ value: v.value, label: v.label, description: v.accent }))}
            ariaLabel={t('voice.voiceTitle')}
            size="sm"
            minWidth={160}
            menuMinWidth={220}
          />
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
