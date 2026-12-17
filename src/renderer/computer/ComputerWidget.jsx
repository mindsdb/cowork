import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { computerControl } from '../platform/host';
import { useTranslation } from '../lib/i18n';
import { fetchComputerStatus } from '../cowork/api';
import { createDictationSession } from '../cowork/lib/voice/dictationSession';
import { joinDictated } from '../cowork/lib/voice/useDictation';
import { onVoiceZdrOff } from '../cowork/lib/voice/zdrVoice';
import VoiceWaves from '../cowork/components/VoiceWaves';
import { CONFIRM_ARM_MS, ConfirmClock } from '../../shared/computer-contract';
import { INITIAL_WIDGET, SETTLING, widgetReducer } from './widgetState';
import { planFlight, pointAt } from './flight';
import { postComputerTurn, widgetVoiceAvailable } from './widgetTurn';
import './computer-widget.css';

/* The "Talk to your Mac" widget (ENG-5748): an orb in the corner of the
   screen and a pill beside it. Hold the talk shortcut to speak (rings follow
   the microphone's level), let go to send; or click the orb to type. The
   answer streams into a card above the pill. While anton works the orb flies
   to what it is about to touch (an eased Bézier), and a confirm pill asks
   before a risky step: a countdown, Cancel and Do it, no keyboard shortcut,
   clicks in its first half second ignored, the countdown paused while the
   pointer is over it, and no answer is no.

   Voice comes only where the voice call is offered (MindsHub as the model
   provider, not under ZDR); elsewhere the shortcut and the orb open the typed
   field. */

const HOME_MARGIN = 28;
const ORB = 52;
const SETTLE_MS = 2600;

function homePoint() {
  return { x: window.innerWidth - HOME_MARGIN - ORB / 2, y: window.innerHeight - HOME_MARGIN - ORB / 2 };
}

function reducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
}

function ConfirmPill({ confirm, onAnswer, onHover }) {
  const { t } = useTranslation('computer');
  // One clock per pill: the parent keys this component by the confirm's id.
  const [clock] = useState(() => new ConfirmClock(confirm.countdownS, Date.now()));
  const [left, setLeft] = useState(confirm.countdownS);

  useEffect(() => {
    const timer = setInterval(() => {
      setLeft(Math.ceil(clock.left(Date.now()) / 1000));
      // Main answers `timeout` on its own clock; this only shows it.
      clock.expired(Date.now());
    }, 200);
    return () => clearInterval(timer);
  }, [clock]);

  const choose = (choice) => {
    // A click in the first half second is ignored here, and again in main.
    if (!clock.click(choice, Date.now())) return;
    onAnswer(choice);
  };
  const hover = (on) => {
    clock.hover(on, Date.now());
    onHover(on);
  };

  return (
    // Hovering anywhere over the pill pauses its countdown.
    <div className="cw-confirm-hover" onMouseEnter={() => hover(true)} onMouseLeave={() => hover(false)}>
    <div
      className="cw-confirm"
      role="alertdialog"
      aria-labelledby="cw-confirm-summary"
      aria-describedby="cw-confirm-detail"
      style={{ '--cw-arm': `${CONFIRM_ARM_MS}ms` }}
    >
      <div className="cw-confirm__text">
        <strong id="cw-confirm-summary">{confirm.summary}</strong>
        {confirm.detail && <span id="cw-confirm-detail">{confirm.detail}</span>}
      </div>
      <div className="cw-confirm__actions">
        <span className="cw-confirm__count" aria-live="polite">{t('confirm.countdown', { seconds: Math.max(0, left) })}</span>
        <button type="button" className="cw-btn" onClick={() => choose('cancel')}>{t('confirm.cancel')}</button>
        <button type="button" className="cw-btn cw-btn--go" onClick={() => choose('approve')}>{t('confirm.approve')}</button>
      </div>
    </div>
    </div>
  );
}

export default function ComputerWidget() {
  const { t } = useTranslation('computer');
  const [model, dispatch] = useReducer(widgetReducer, INITIAL_WIDGET);
  const [voiceOk, setVoiceOk] = useState(false);
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState('');
  const [orbAt, setOrbAtState] = useState(homePoint);
  const orbAtRef = useRef(null);
  const setOrbAt = useCallback((p) => {
    orbAtRef.current = p;
    setOrbAtState(p);
  }, []);
  const meters = useRef({});
  const orbRef = useRef(null);
  const shellRef = useRef(null);
  const inputRef = useRef(null);
  const turn = useRef(null);
  const dictation = useRef(null);
  const transcript = useRef('');
  const flight = useRef(0);

  // ---- Voice availability: the server's word (/computer/status voice_available). ----
  useEffect(() => {
    let live = true;
    const read = async () => {
      const status = await fetchComputerStatus();
      if (live) setVoiceOk(widgetVoiceAvailable(status));
    };
    void read();
    const off = onVoiceZdrOff(() => setVoiceOk(false));
    window.addEventListener('focus', read);
    return () => { live = false; off(); window.removeEventListener('focus', read); };
  }, []);

  // ---- Tray labels in the person's language. ----
  useEffect(() => {
    computerControl.setTrayLabels({
      title: t('tray.title'), listen: t('tray.listen'), stopListening: t('tray.stopListening'),
      type: t('tray.type'), stop: t('tray.stop'), settings: t('tray.settings'),
    });
  }, [t]);

  // ---- The turn. ----
  const endTurn = useCallback(() => {
    turn.current = null;
    computerControl.turnEnded();
  }, []);

  /* Posts the turn; false when main refused it (it came right after the agent's
     own input, so it could be the agent's typing). */
  const submit = useCallback(async (text) => {
    const request = text.trim();
    if (!request) return true;
    if (!(await computerControl.submitText(request).catch(() => false))) return false;
    setNotice('');
    turn.current?.abort();
    dispatch({ type: 'submit', text: request });
    let lastActivity = 0;
    const mine = postComputerTurn(request, {
      // At most every 10 s: enough to keep main's five-minute idle clock from firing mid-turn.
      onActivity: () => {
        const now = Date.now();
        if (turn.current !== mine || now - lastActivity < 10_000) return;
        lastActivity = now;
        computerControl.turnActivity();
      },
      onChunk: (delta) => { if (turn.current === mine) dispatch({ type: 'chunk', text: delta }); },
      onDone: () => { if (turn.current === mine) { dispatch({ type: 'done' }); endTurn(); } },
      onError: (message) => { if (turn.current === mine) { dispatch({ type: 'failed', message: message || t('error.generic') }); endTurn(); } },
    });
    turn.current = mine;
    return true;
  }, [endTurn, t]);

  /* A refused request is kept, in the typed field, to send again. */
  const keep = useCallback((text) => {
    setDraft(text);
    setNotice(t('type.busy'));
    dispatch({ type: 'type_open' });
  }, [t]);

  // ---- Talk: hold to speak, let go to send. ----
  useEffect(() => {
    const session = createDictationSession({
      mode: 'computer',
      onText: (delta, fresh) => {
        transcript.current = joinDictated(transcript.current, delta, fresh);
        dispatch({ type: 'transcript', text: transcript.current });
      },
      onError: (message) => { if (message) dispatch({ type: 'failed', message }); },
      onMeter: (meter) => { meters.current = meter ? { user: meter } : {}; },
    });
    dictation.current = session;
    return () => session.dispose();
  }, []);

  useEffect(() => computerControl.onTalk((edge) => {
    if (edge === 'down') {
      if (!voiceOk) {
        dispatch({ type: 'type_open' });
        return;
      }
      transcript.current = '';
      dispatch({ type: 'talk_down' });
      void dictation.current?.start();
      return;
    }
    if (!voiceOk) return;
    dispatch({ type: 'talk_up' });
    void dictation.current?.stop().then(() => {
      const said = transcript.current.trim();
      if (said) void submit(said).then((sent) => { if (!sent) keep(said); });
    });
  }), [voiceOk, submit, keep]);

  // ---- Main's events. ----
  useEffect(() => computerControl.onWidgetEvent((event) => dispatch({ type: 'event', event })), []);

  useEffect(() => {
    if (!model.stops) return;
    turn.current?.abort();
    void dictation.current?.stop();
    endTurn();
  }, [model.stops, endTurn]);

  useEffect(() => {
    if (!SETTLING.has(model.phase)) return undefined;
    const timer = setTimeout(() => dispatch({ type: 'settle' }), model.answer ? SETTLE_MS * 3 : SETTLE_MS);
    return () => clearTimeout(timer);
  }, [model.phase, model.answer]);

  // ---- The flight. ----
  // The flight starts from wherever the orb is when the target changes.
  const preview = model.preview;
  useEffect(() => {
    const target = preview ?? homePoint();
    const plan = planFlight(orbAtRef.current ?? homePoint(), target, reducedMotion());
    const started = performance.now();
    const step = (now) => {
      const f = plan.duration === 0 ? 1 : Math.min(1, (now - started) / (plan.duration * 1000));
      setOrbAt(pointAt(plan, f));
      if (f < 1) flight.current = requestAnimationFrame(step);
    };
    flight.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(flight.current);
  }, [preview, setOrbAt]);

  // ---- Mic-level rings. ----
  useEffect(() => {
    if (model.phase !== 'listening') return undefined;
    const still = reducedMotion();
    const orb = orbRef.current;
    const buf = new Uint8Array(128);
    let frame = 0;
    let smooth = 0;
    const tick = () => {
      const analyser = meters.current.user;
      let level = 0;
      if (analyser) {
        analyser.getByteFrequencyData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i += 1) sum += buf[i];
        level = Math.min(1, (sum / buf.length / 255) * 2.6);
      }
      smooth += (level - smooth) * 0.3;
      orb?.style.setProperty('--orb-level', still ? (level > 0.08 ? '0.6' : '0.15') : smooth.toFixed(3));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(frame); orb?.style.setProperty('--orb-level', '0'); };
  }, [model.phase]);

  // ---- The pill's rect, so main lets clicks through everywhere else. ----
  const focusWanted = model.typing || model.confirm !== null;
  useLayoutEffect(() => {
    const el = shellRef.current;
    if (!el) return undefined;
    const report = () => {
      const r = el.getBoundingClientRect();
      computerControl.setPill({ x: r.left, y: r.top, width: r.width, height: r.height }, focusWanted);
    };
    report();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(report) : null;
    observer?.observe(el);
    return () => observer?.disconnect();
  }, [focusWanted, orbAt, model.phase, model.answer, model.confirm, model.typing]);

  useEffect(() => {
    if (model.typing) inputRef.current?.focus();
  }, [model.typing]);

  const sendTyped = (e) => {
    e.preventDefault();
    const text = draft;
    void submit(text).then((sent) => {
      if (sent) setDraft('');
      else keep(text);
    });
  };

  const answerConfirm = (choice) => {
    if (model.confirm) computerControl.answerConfirm({ id: model.confirm.id, choice });
  };
  const hoverConfirm = (on) => {
    if (model.confirm) computerControl.answerConfirm({ id: model.confirm.id, hover: on });
  };

  let line = model.label;
  if (!line && model.phase === 'listening') line = model.transcript || t('state.listening');
  if (!line && model.phase === 'thinking') line = t('state.thinking');
  if (!line && model.phase === 'working') line = t('state.working');
  if (!line && model.phase === 'stopped') line = t('state.stopped');
  if (!line && model.phase === 'error') line = model.error || t('error.generic');
  if (!line && model.phase === 'done' && !model.answer) line = t('state.done');

  const atHome = !model.preview;

  return (
    <div className="cw-root" data-phase={model.phase}>
      {!atHome && (
        <div className="cw-orb-flying" style={{ left: orbAt.x - ORB / 2, top: orbAt.y - ORB / 2 }} aria-hidden="true">
          <span className="voice-orb is-working"><span className="voice-orb__fill" /></span>
          {model.preview.label && <span className="cw-preview-label">{model.preview.label}</span>}
        </div>
      )}
      <div ref={shellRef} className={`cw-shell${atHome ? ' is-home' : ''}`} style={{ right: HOME_MARGIN, bottom: HOME_MARGIN }}>
        {model.answer && model.phase !== 'listening' && (
          <section className="cw-answer" aria-live="polite" aria-label={t('answer.label')}>{model.answer}</section>
        )}
        {model.confirm && <ConfirmPill key={model.confirm.id} confirm={model.confirm} onAnswer={answerConfirm} onHover={hoverConfirm} />}
        <div className="cw-row">
          {(line || model.typing) && (
            <div className="cw-pill">
              {model.typing ? (
                <form className="cw-type" onSubmit={sendTyped}>
                  <input
                    ref={inputRef}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Escape') { setDraft(''); dispatch({ type: 'type_close' }); } }}
                    placeholder={t('type.placeholder')}
                    aria-label={t('type.label')}
                    maxLength={2000}
                  />
                </form>
              ) : (
                <span className="cw-line">{line}</span>
              )}
              {model.phase === 'listening' && <span className="cw-waves"><VoiceWaves meters={meters} active /></span>}
              {model.typing && notice && <span className="cw-note" role="status">{notice}</span>}
              {!voiceOk && model.typing && !notice && <span className="cw-note">{t('type.voiceUnavailable')}</span>}
            </div>
          )}
          <button
            ref={orbRef}
            type="button"
            className={`voice-orb cw-orb${model.phase === 'thinking' || model.phase === 'working' ? ' is-working' : ''}`}
            data-phase={model.phase}
            aria-label={model.typing ? t('orb.closeType') : t('orb.type')}
            onClick={() => dispatch({ type: model.typing ? 'type_close' : 'type_open' })}
          >
            <span className="cw-ring" aria-hidden="true" />
            <span className="cw-ring cw-ring--2" aria-hidden="true" />
            <span className="voice-orb__fill" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
