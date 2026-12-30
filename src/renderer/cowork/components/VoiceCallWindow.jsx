import Ico from './Icons';
import Menu from './ui/Menu';
import { Tooltip } from './ui';
import VoiceWaves from './VoiceWaves';
import VoiceFeed from './VoiceFeed';
import { useState } from 'react';
import { VOICES, activeElevenLabsVoice, callVoiceLabel, setVoicePrefs, useElevenLabsVoices, useVoicePrefs } from '../lib/voice/voicePrefs';
import { VoiceLibraryDialog } from './VoicePicker';
import './voice-call.css';
import { FADE_MS, fadeStyle, readingMs, useFade } from '../lib/voice/useFade';
import { useTranslation } from '../../lib/i18n';
import { host } from '../../platform/host';
import { asksAdminForFunds, offersBilling } from '../lib/billingLinks';
import { USAGE_ACTIONS, usageActionUrl } from '../lib/usageWarnings';
import { useHubUsageContext } from '../lib/hubUsageContext';
import { useConsoleLink } from '../hooks/useConsoleLink';
import { trackBillingOpened } from '../lib/analytics';

// The voice call's card (ENG-4138, prototype): the call's sound waves, who is
// on it and what they are doing, and mute. The X in the corner ends the call
// (or closes an ended one's card). `call` is useVoiceCall's. Mute is the
// composer's Send button: it mutes and signs off (Anton says goodbye, the card
// folds away and the call ends). The chevron by the name picks the voice,
// which moves the call to it at once (App listens to voicePrefs).
//
// `docked`: in the sidebar, above its footer, where the onboarding steps sit.
// Otherwise (sidebar collapsed, phone) it floats in that corner.
//
// ENG-5766: the call's requests show no bubble in the chat, so the card shows
// what Anton is doing for the call (`activity`, lib/voice/callActivity.js),
// and a tap on its status has Anton say how it's going (`giveUpdate`). While
// the microphone is on there is always a visible Stop, which hangs up at once:
// on the card, and on a small Listening pill while the card has faded out.
//
// `detail`: the whole of a long answer the call said in short ("The rest is
// on the screen"), or what a read found (`detailRead`), shown under the
// status for its reading time (a read's for about 8 s: it was said), then
// gone; a newer one replaces it at once (useFade.js).

// The status line's key for each phase that has one of its own.
const STATUS = {
  starting: 'voiceCall.connecting',
  ending: 'voiceCall.ending',
};

export default function VoiceCallWindow({ call, agentLabel = 'Anton', docked = false, activity = null, detail = '', detailRead = false, feed = null }) {
  const { phase, notice, working, micOn, meters, closing, lingering } = call;
  const detailMs = detailRead ? FADE_MS.read : readingMs(detail);
  const detailShows = useFade(phase === 'live' ? detail : '', detailMs);
  const prefs = useVoicePrefs();
  // ENG-6109: ElevenLabs voices, while MindsHub audio is available; the library holds the rest.
  const eleven = useElevenLabsVoices();
  const [library, setLibrary] = useState(false);
  const { t } = useTranslation('chat');
  const usageContext = useHubUsageContext();
  const consoleLink = useConsoleLink();
  if (phase === 'idle') return null;
  const live = phase === 'live';
  const ended = phase === 'ended';

  let status = STATUS[phase] ? t(STATUS[phase]) : '';
  if (live) status = working ? t('voiceCall.working') : (micOn ? t('voiceCall.listening') : t('voiceCall.talkSoon'));
  // A call-back before Anton speaks: the microphone is off until he does.
  if (call.analyzing) status = t('voiceCall.analyzing');
  if (call.previewing && (live || phase === 'starting')) status = t('voiceCall.trying', { voice: callVoiceLabel(prefs) });
  // A member can't add funds: the refusal names the missing credits, and the
  // line under it asks an admin to add them.
  const asksAdmin = asksAdminForFunds(usageContext?.usage);
  if (ended) status = (call.needsCredits && asksAdmin ? t('voiceCall.needsCreditsMobile') : notice) || t('voiceCall.ended');

  // Until the session is live: one quiet line, no waves, so the card never
  // looks like it listens before it can.
  if (phase === 'starting') {
    return (
      <div
        role="dialog" /* ds-ignore: non-modal call card that floats over the page while you keep working */
        aria-label={t('voiceCall.dialogLabel', { agent: agentLabel })}
        className={`voice-call voice-call--connecting${docked ? ' voice-call--docked' : ''}`}
      >
        <span className="voice-call__spin" aria-hidden="true" />
        <span className="voice-call__connecting" aria-live="polite">{call.analyzing ? t('voiceCall.analyzing') : t('voiceCall.connectingVoice')}</span>
        <Tooltip content={t('voiceCall.endCall')}>
          <button type="button" className="voice-call__x" onClick={call.hangUp} aria-label={t('voiceCall.endCall')}>
            {Ico.close(12)}
          </button>
        </Tooltip>
      </div>
    );
  }

  // Listening: the microphone is on and the call can still hear.
  const listening = live && micOn && !closing && !call.previewing;
  let doing = '';
  if (live && activity) doing = activity.step ? t('voiceCall.activityStep', { step: activity.step }) : t('voiceCall.activityRequest', { request: activity.request });
  const statusLine = (
    <>
      <span className="voice-call__status-line" aria-live="polite">
        {live && <span className="voice-call__dot" aria-hidden="true" />}
        {status}
      </span>
      {doing && <span className="voice-call__activity">{doing}</span>}
    </>
  );
  const stopButton = (className) => (
    <Tooltip content={t('voiceCall.stopListening')}>
      <button
        type="button"
        className={className}
        onClick={call.hangUp}
        aria-label={t('voiceCall.stopListening')}
      >
        <span className="voice-call__stop-square" aria-hidden="true" />
        {t('voiceCall.stop')}
      </button>
    </Tooltip>
  );

  return (
    <div className={`voice-call-slot${docked ? ' voice-call-slot--docked' : ''}`}>
      <div
        role="dialog" /* ds-ignore: non-modal call card that floats over the page while you keep working */
        aria-label={t('voiceCall.dialogLabel', { agent: agentLabel })}
        className={`voice-call${docked ? ' voice-call--docked' : ''}${working ? ' is-working' : ''}${ended ? ' is-ended' : ''}${closing ? ' is-closing' : ''}${lingering ? ' is-lingering' : ''}`}
        // Faded out: hidden from sight, from screen readers and from focus.
        aria-hidden={lingering || undefined}
        inert={lingering || undefined}
      >
        <Tooltip content={ended ? t('voiceCall.close') : t('voiceCall.endCall')}>
          <button
            type="button"
            className="voice-call__x"
            onClick={ended ? call.dismiss : call.hangUp}
            aria-label={ended ? t('voiceCall.close') : t('voiceCall.endCall')}
          >
            {Ico.close(12)}
          </button>
        </Tooltip>
        {!ended && <VoiceWaves meters={meters} active={live} working={working} />}
        <div className="voice-call__row">
          <div className="voice-call__who">
            <div className="voice-call__name">
              <span className="voice-call__title">{agentLabel}</span>
              {!ended && (
                <Menu
                  side="top"
                  align="start"
                  width={220}
                  ariaLabel={t('voiceCall.voice')}
                  tooltip={t('voiceCall.changeVoice')}
                  trigger={(
                    <button type="button" className="voice-call__voice" aria-label={t('voiceCall.voiceAriaLabel', { voice: callVoiceLabel(prefs) })}>
                      {Ico.chevDown(12)}
                    </button>
                  )}
                  items={callVoiceItems({ prefs, eleven, t, onMore: () => setLibrary(true) })}
                />
              )}
            </div>
            {/* A tap: Anton says how the call's work is going (ENG-5766). */}
            {live && !call.previewing ? (
              <Tooltip content={t('voiceCall.tapForUpdate')}>
                <button
                  type="button"
                  className="voice-call__status voice-call__status--tap"
                  onClick={() => call.giveUpdate?.()}
                >
                  {statusLine}
                </button>
              </Tooltip>
            ) : (
              <div className="voice-call__status">{statusLine}</div>
            )}
            {/* ENG-6109: the ElevenLabs voice gave way to GPT-Live's for this call. */}
            {live && call.relayNote ? <div className="voice-call__detail" role="status">{call.relayNote}</div> : null}
            {live && detailShows && <div key={detail} className="voice-call__detail fades-out" style={fadeStyle(detailMs)} aria-live="polite">{detail}</div>}
            {/* ENG-5836: the call's goals and how each went (main's feed, on the desktop). */}
            {live && feed?.length ? <VoiceFeed cards={feed} agentLabel={agentLabel} /> : null}
            {/* Refused for want of credits (ENG-4923): straight to adding some,
                or for a member, a line asking an admin to. */}
            {ended && call.needsCredits && offersBilling() && asksAdmin && (
              <div className="voice-call__status">{t('voiceCall.askAdmin')}</div>
            )}
            {ended && call.needsCredits && offersBilling() && !asksAdmin && (
              <button
                type="button"
                className="voice-call__text-btn voice-call__add-credits"
                onClick={() => {
                  trackBillingOpened('voice_call');
                  host.openExternal(consoleLink(usageActionUrl(USAGE_ACTIONS.addFunds, {
                    isBillingOwner: Boolean(usageContext?.usage?.isBillingOwner),
                  })));
                }}
              >
                {t('voiceCall.addCredits')}
              </button>
            )}
          </div>
          {!ended && (
            <div className="voice-call__controls">
              {listening && stopButton('voice-call__text-btn voice-call__stop')}
              <Tooltip content={t('voiceCall.mute')}>
                {/* Native title only while disabled: a disabled button fires no
                    hover events, so the Tooltip can't open. */}
                <button
                  type="button"
                  className={`send-btn voice-call__mic${micOn ? '' : ' is-off'}`}
                  onClick={call.signOff}
                  disabled={!live || !micOn}
                  aria-label={t('voiceCall.muteAndEnd')}
                  title={(!live || !micOn) ? t('voiceCall.mute') : undefined}
                >
                  {micOn ? Ico.mic(16) : Ico.micOff(16)}
                </button>
              </Tooltip>
            </div>
          )}
        </div>
      </div>
      {/* Faded out but still listening: Listening and Stop stay in sight. */}
      {lingering && listening && (
        <div className="voice-listening" role="status">
          <span className="voice-call__dot" aria-hidden="true" />
          <span className="voice-listening__label">{t('voiceCall.listening')}</span>
          {stopButton('voice-listening__stop')}
        </div>
      )}
      <VoiceLibraryDialog
        open={library}
        onClose={() => setLibrary(false)}
        selectedId={activeElevenLabsVoice(prefs)?.id || ''}
        subtitle={t('voiceCall.librarySubtitle')}
        onPick={(voice) => { setLibrary(false); setVoicePrefs({ elevenlabs: { id: voice.id, name: voice.name } }); }}
      />
    </div>
  );
}

// How many ElevenLabs voices the menu lists before "More voices…".
const MENU_ELEVEN = 6;

/** The card's voice menu: GPT-Live's voices, then (ENG-6109) ElevenLabs voices and the library. */
export function callVoiceItems({ prefs, eleven, t, onMore }) {
  const active = activeElevenLabsVoice(prefs);
  const mark = (on) => (on ? Ico.check(12) : <span style={{ width: 12 }} />);
  const gpt = VOICES.map((v) => {
    const on = !active && v.value === prefs.voice;
    return {
      key: v.value,
      label: v.label,
      hint: v.accent,
      icon: mark(on),
      aria: { role: 'menuitemradio', 'aria-checked': on },
      onClick: () => setVoicePrefs({ voice: v.value, elevenlabs: null }),
    };
  });
  if (!eleven?.voices?.length) return [{ heading: t('voiceCall.voice') }, ...gpt];
  // The one picked and the remembered voice-over voice first, then the list.
  const firstIds = [active?.id, eleven.remembered?.id].filter(Boolean);
  const ordered = [
    ...firstIds.map((id) => eleven.voices.find((v) => v.id === id)).filter(Boolean),
    ...eleven.voices.filter((v) => !firstIds.includes(v.id)),
  ].filter((v, i, all) => all.findIndex((o) => o.id === v.id) === i).slice(0, MENU_ELEVEN);
  return [
    { heading: t('voiceCall.groupGptLive') },
    ...gpt,
    { divider: true },
    { heading: t('voiceCall.groupElevenLabs') },
    ...ordered.map((v) => {
      const on = active?.id === v.id;
      return {
        key: `el:${v.id}`,
        label: v.name,
        hint: [v.accent, v.gender].filter(Boolean).join(' · ') || undefined,
        icon: mark(on),
        aria: { role: 'menuitemradio', 'aria-checked': on },
        onClick: () => setVoicePrefs({ elevenlabs: { id: v.id, name: v.name } }),
      };
    }),
    { key: 'el:more', label: t('voiceCall.moreVoices'), icon: <span style={{ width: 12 }} />, onClick: onMore },
  ];
}
