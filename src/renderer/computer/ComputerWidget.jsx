import Button from '../cowork/components/ui/Button';
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { computerControl, computerOs } from '../platform/host';
import { useTranslation } from '../lib/i18n';
import { fetchComputerStatus } from '../cowork/api';
import { onVoiceZdrOff } from '../cowork/lib/voice/zdrVoice';
import VoiceWaves from '../cowork/components/VoiceWaves';
import Ico from '../cowork/components/Icons';
import Tooltip from '../cowork/components/ui/Tooltip';
import { CONFIRM_ARM_MS, ConfirmClock, INITIAL_TALK, talkInput } from '../../shared/computer-contract';
import { FADE_MS, fadeStyle, readingMs, useFade } from '../cowork/lib/voice/useFade';
import { INITIAL_WIDGET, SETTLING, endedTaskKey, widgetCaption, widgetLine, widgetReducer, withoutTask } from './widgetState';
import { planFlight, pointAt } from './flight';
import { clampHome, isDrag, ORB, placement, readHome, writeHome } from './home';
import { levelMeter, widgetVoiceAvailable } from './widgetTurn';
import { DockDots, DockPanel, useDockFlights, useDockHover } from './WidgetDock';
import { OrbBootRing, useOrbBoot } from './OrbBoot';
import { ActionOrb, useActionOrb } from './ActionOrb';
import { dockItemsOf } from '../../shared/widget-dock';
import './computer-widget.css';

/* The helper's OS names the computer in the widget's words: "your PC" on Windows. */
const PC = computerOs() === 'win32';

/* The "Talk to your Mac" widget (ENG-5748): an orb in the corner of the
   screen and a pill beside it. Hold the talk shortcut to speak (rings follow
   the microphone's level), let go to send; or click the orb to type. A typed
   request's answer streams into a card above the pill; a call's words are
   heard, never shown.

   The orb and its bubble are the widget, and nothing moves or resizes them
   (ENG-5770 owner retest): in a call the bubble is the wave and the call's
   controls, the same size whatever happens. Everything to read goes in one
   caption slot beside it, one short line that replaces the last in place:
   what it is doing ("Reading Terminal"), else its status word, a failure, or
   a question waiting on the person. Nothing shows while the agent speaks:
   the wave says so. Messages go away on their own (useFade.js): after about
   4 s, a failure or a finished task's news after about 6 s, a typed answer
   after its reading time; a question waiting on the person stays. While
   anton works the orb flies to what it is about to touch (an eased Bézier).
   It wears the in-app voice card's look (the app's tokens). A confirm pill asks
   before a risky step: a countdown, Cancel and Do it, no keyboard shortcut,
   clicks in its first half second ignored, the countdown paused while the
   pointer is over it, and no answer is no.

   Voice comes only where the voice call is offered (MindsHub as the model
   provider, not under ZDR); elsewhere the shortcut and the orb open the typed
   field. */

const SETTLE_MS = 2600;
// "Connecting" gives up when the call never reports back.
const CONNECTING_GIVE_UP_MS = 20_000;
/* The stock bear, beside this page in every renderer build (public/). */
const STOCK_ICON = './minds-icon.svg';

/* The call's levels, 0..1, as the app's window last sent them (one widget per
   page); the wave reads them through stand-in analysers. */
const callLevels = { user: 0, agent: 0 };
const callMeters = { current: { user: levelMeter(() => callLevels.user), agent: levelMeter(() => callLevels.agent) } };

const storage = () => {
  try { return window.localStorage; } catch { return null; }
};

function savedHome() {
  return readHome(storage(), window.innerWidth, window.innerHeight);
}

/* The brand in the orb, in white: the organization's icon, else the bear,
   drawn as a white silhouette through a CSS mask, so any logo reads on the
   orb. */
function OrbIcon({ icon }) {
  const url = `url("${icon || STOCK_ICON}")`;
  return (
    <span className="cw-orb-icon" aria-hidden="true">
      <span className="cw-orb-mark" data-icon={icon ? 'org' : 'stock'} style={{ WebkitMaskImage: url, maskImage: url }} />
    </span>
  );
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
        <Button variant="default" size="sm" onClick={() => choose('cancel')}>{t('confirm.cancel')}</Button>
        <Button variant="primary" size="sm" onClick={() => choose('approve')}>{t('confirm.approve')}</Button>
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
  const [home, setHome] = useState(savedHome);
  const [brandIcon, setBrandIcon] = useState(null);
  const homeRef = useRef(home);
  const drag = useRef(null);
  const dragged = useRef(false);
  const [orbAt, setOrbAtState] = useState(savedHome);
  const orbAtRef = useRef(null);
  const setOrbAt = useCallback((p) => {
    orbAtRef.current = p;
    setOrbAtState(p);
  }, []);
  const orbRef = useRef(null);
  const shellRef = useRef(null);
  const inputRef = useRef(null);
  const flight = useRef(0);
  const talk = useRef(INITIAL_TALK);
  // The dock: minimized widgets (main's list), and the dots flying into the orb or out of it.
  const [dock, setDock] = useState([]);
  const dockHover = useDockHover(dock.length);
  const dockFlights = useDockFlights(home, reducedMotion);
  // The action orb: out of the bear orb to each voice step's target, and to Anton's preview; the bear orb stays home.
  const actionOrb = useActionOrb(home, reducedMotion);
  // A minimized widget back: its dot flies out of the orb to its spot, then its window shows and unfolds.
  const restoreDocked = async (item) => {
    dockHover.close();
    const out = await Promise.resolve(computerControl.dock?.(item.id, 'restore')).catch(() => null);
    if (!out?.ok) return;
    if (out.at) await dockFlights.flyOut(out.at);
    void Promise.resolve(computerControl.dock?.(item.id, 'show')).catch(() => {});
  };
  const closeDocked = (item) => { void Promise.resolve(computerControl.dock?.(item.id, 'close')).catch(() => {}); };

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

  // Main starts the call on the talk key's down edge, only with voice available.
  useEffect(() => { computerControl.setVoiceAvailable?.(voiceOk); }, [voiceOk]);

  // ---- Tray labels in the person's language ("Talk to your PC" on Windows). ----
  useEffect(() => {
    computerControl.setTrayLabels({
      title: t(PC ? 'tray.titlePc' : 'tray.title'), listen: t('tray.listen'), stopListening: t('tray.stopListening'),
      type: t('tray.type'), stop: t('tray.stop'), settings: t('tray.settings'),
      showWidget: t('tray.showWidget'), hideWidget: t('tray.hideWidget'), turnOff: t(PC ? 'tray.turnOffPc' : 'tray.turnOff'),
    });
  }, [t]);

  // ---- The typed request: main runs it and streams it back as `turn` events. ----
  /* Sends the request; false when main refused it (it came right after the
     agent's own input, so it could be the agent's typing). */
  const submit = useCallback(async (text) => {
    const request = text.trim();
    if (!request) return true;
    if (!(await computerControl.submitText(request).catch(() => false))) return false;
    setNotice('');
    dispatch({ type: 'submit', text: request });
    return true;
  }, []);

  /* A refused request is kept, in the typed field, to send again. */
  const keep = useCallback((text) => {
    setDraft(text);
    setNotice(t('type.busy'));
    dispatch({ type: 'type_open' });
  }, [t]);

  // ---- Talk: the app's voice call, run by the app's window, as the app's
  // voice card runs it: a tap of the shortcut (or a click on the orb) starts
  // it hands-free, the microphone open the whole call with its own
  // turn-taking, and a tap ends it. ----
  const talkAction = useCallback((input) => {
    const { state, action } = talkInput(talk.current, input);
    talk.current = state;
    if (action === 'hands_free') dispatch({ type: 'connecting' });
    if (action) computerControl.callControl(action);
  }, []);

  // The talk key: main already handed the call its start or its end on the
  // key's down edge (computer-host.ts), so the call connects at once; here
  // the widget only shows it.
  useEffect(() => computerControl.onTalk((edge) => {
    if (!voiceOk) {
      if (edge === 'down') dispatch({ type: 'type_open' });
      return;
    }
    if (edge !== 'down') return;
    const { state, action } = talkInput(talk.current, 'down');
    talk.current = state;
    if (action === 'hands_free') dispatch({ type: 'connecting' });
  }), [voiceOk]);

  // A call that never reports back (the app's window gone) stops "Connecting".
  useEffect(() => {
    if (!model.connecting) return undefined;
    const timer = setTimeout(() => dispatch({ type: 'connecting_off' }), CONNECTING_GIVE_UP_MS);
    return () => clearTimeout(timer);
  }, [model.connecting]);

  // ---- Main's events. ----
  useEffect(() => computerControl.onWidgetEvent((event) => {
    if (event.kind === 'brand') {
      setBrandIcon(event.icon || null);
      return;
    }
    if (event.kind === 'dock') {
      setDock(dockItemsOf(event.items));
      return;
    }
    // Restored by voice: the dot flies out of the orb to the window's spot (main shows the window as it lands).
    if (event.kind === 'dock_out') {
      void dockFlights.flyOut({ x: event.x, y: event.y });
      return;
    }
    if (event.kind === 'dock_in') {
      dockFlights.flyIn({ x: event.x, y: event.y });
      return;
    }
    if (event.kind === 'aim') {
      actionOrb.aim(event);
      return;
    }
    if (event.kind === 'aim_end') {
      actionOrb.end(event.how);
      return;
    }
    if (event.kind === 'call') {
      const { call } = event;
      callLevels.user = call.userLevel;
      callLevels.agent = call.agentLevel;
      // A tap ends the call while one is on, and starts one otherwise.
      talk.current = { inCall: call.phase === 'live' || call.phase === 'starting' };
    }
    if (event.kind === 'turn' && event.event.type === 'failed') {
      dispatch({ type: 'failed', message: event.event.message || t('error.generic') });
      return;
    }
    dispatch({ type: 'event', event });
  }), [t, dockFlights, actionOrb]);

  // ---- Home: where the person put the orb, kept on screen when the window changes size. ----
  useEffect(() => {
    homeRef.current = home;
  }, [home]);
  useEffect(() => {
    const resized = () => setHome(savedHome());
    window.addEventListener('resize', resized);
    return () => window.removeEventListener('resize', resized);
  }, []);

  // A stop (Esc twice, the tray) ends the typed request and the call.
  useEffect(() => {
    if (!model.stops) return;
    computerControl.cancelTurn();
    computerControl.callControl('end');
    talk.current = INITIAL_TALK;
  }, [model.stops]);

  useEffect(() => {
    if (!SETTLING.has(model.phase)) return undefined;
    // A failure shows as long as any notice; the answer card goes on its own time.
    const timer = setTimeout(() => dispatch({ type: 'settle' }), model.phase === 'error' ? FADE_MS.notice : SETTLE_MS);
    return () => clearTimeout(timer);
  }, [model.phase]);

  // ---- The flight. ----
  // The flight starts from wherever the orb is when the target changes.
  const preview = model.preview;
  // Anton's preview flies the action orb (the owner's design): the bear orb never leaves home for it.
  const flyPreview = actionOrb.preview;
  useEffect(() => { flyPreview(preview); }, [preview, flyPreview]);
  useEffect(() => {
    const target = home;
    // While the person drags the orb it follows the pointer, no flight.
    const plan = planFlight(orbAtRef.current ?? home, target, reducedMotion() || drag.current?.moving === true);
    const started = performance.now();
    const step = (now) => {
      const f = plan.duration === 0 ? 1 : Math.min(1, (now - started) / (plan.duration * 1000));
      setOrbAt(pointAt(plan, f));
      if (f < 1) flight.current = requestAnimationFrame(step);
    };
    flight.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(flight.current);
  }, [home, setOrbAt]);

  // ---- The call's level in the rings: the person's while they talk, Anton's while he speaks. ----
  const speaking = model.phase === 'listening' || model.call?.agentSpeaking === true;
  useEffect(() => {
    if (!speaking) return undefined;
    const still = reducedMotion();
    const orb = orbRef.current;
    let frame = 0;
    let smooth = 0;
    const tick = () => {
      const level = Math.max(callLevels.user, callLevels.agent);
      smooth += (level - smooth) * 0.3;
      orb?.style.setProperty('--orb-level', still ? (level > 0.08 ? '0.6' : '0.15') : smooth.toFixed(3));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(frame); orb?.style.setProperty('--orb-level', '0'); };
  }, [speaking]);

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

  // The status and what it is doing now; never what anyone said. A finished
  // task's news (done, failed…) shows for a notice's time, then the call's own status.
  const taskNews = endedTaskKey(model);
  const taskNewsShows = useFade(taskNews, FADE_MS.notice);
  const shown = widgetLine(taskNews && !taskNewsShows ? withoutTask(model) : model);
  const agent = model.call?.agentName || 'Anton';
  const statusText = shown.status ? t(`status.${shown.status}`) : '';
  const legend = shown.doing
    // A look at a named app says which ("Looking at Slack").
    ? t(`doing.${shown.doing.action === 'look' && shown.doing.target ? 'read' : shown.doing.action}`, { target: shown.doing.target, agent })
    : shown.label;
  const answerMs = readingMs(model.answer);
  // One card per turn: the same words in two turns are two answers; a streaming one keeps its card,
  // and its time is counted again from each new chunk (answerMs grows with it).
  const answerKey = model.phase === 'listening' || !model.answer ? '' : `turn-${model.turns}`;
  const inCall = model.call?.phase === 'live' || model.call?.phase === 'starting';
  // A typed request's answer is read; a call's is heard, never shown.
  const answerShows = useFade(inCall ? '' : answerKey, answerMs);
  // The one line of news beside the widget (its caption slot): replaced in place, gone after its time.
  // The typed field's own news: why it was refused, or that voice isn't available here.
  const typingNote = notice || (voiceOk ? '' : t('type.voiceUnavailable'));
  const caption = widgetCaption({ model, shown, statusText, legend, notice: model.typing ? typingNote : '', fade: FADE_MS });
  const captionKey = caption && !answerShows ? `${caption.status}|${caption.text}` : '';
  const captionShows = useFade(captionKey, caption?.ms ?? 0);
  // The call's controls, as on the app's voice card: Mute, End, and Stop while a computer task runs.
  const micOn = model.call?.micOn !== false;
  // The ring boots as a call starts and shrinks to a dot as it ends; with no call, no ring, border or shadow.
  const callOn = inCall || model.connecting === true;
  const boot = useOrbBoot(callOn, model.call?.phase === 'live', reducedMotion);
  const taskRuns = inCall && ['running', 'waiting_confirm', 'waiting_help'].includes(model.call?.task?.status);
  // The bubble beside the orb: the call (its wave and its controls, the same size whatever happens) or the typed field.
  const pillShows = model.typing || inCall;
  const captionSlot = captionShows && caption ? (
    <div className={`cw-caption-slot${pillShows ? ' is-centered' : ''}`} aria-live="polite">
      <span key={captionKey} className={`cw-caption${caption.ms ? ' fades-out' : ''}`} data-status={caption.status || undefined} style={caption.ms ? fadeStyle(caption.ms) : undefined} title={caption.text}>
        <span className="voice-call__dot" aria-hidden="true" />
        <span className="cw-caption__text">{caption.text}</span>
      </span>
    </div>
  ) : null;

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
  }, [focusWanted, orbAt, home, model.phase, answerShows, model.confirm, model.typing, pillShows, dockHover.open]);

  // The orb flies to a target, and back home: until it lands, the flying one shows.
  const atHome = Math.hypot(orbAt.x - home.x, orbAt.y - home.y) < 1;
  const place = placement(home, window.innerWidth, window.innerHeight);

  /* Drag the orb anywhere: a press that moves 4 px or more is a drag, which
     never toggles the typed field; the new home is saved for this display. */
  const onOrbPointerDown = (e) => {
    if (e.button !== 0) return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: homeRef.current, moving: false };
    dragged.current = false;
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onOrbPointerMove = (e) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moving && !isDrag(dx, dy)) return;
    d.moving = true;
    setHome(clampHome({ x: d.from.x + dx, y: d.from.y + dy }, window.innerWidth, window.innerHeight));
  };
  const onOrbPointerUp = (e) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (!d.moving) return;
    dragged.current = true;
    writeHome(storage(), window.innerWidth, window.innerHeight, homeRef.current);
  };
  const onOrbClick = () => {
    // The click that ends a drag is not a click.
    if (dragged.current) {
      dragged.current = false;
      return;
    }
    // With voice, a click starts or ends the call; without it, it opens the typed field.
    if (voiceOk && !model.typing) talkAction('click');
    else dispatch({ type: model.typing ? 'type_close' : 'type_open' });
  };
  const onOrbContextMenu = (e) => {
    e.preventDefault();
    computerControl.orbMenu(e.clientX, e.clientY);
  };

  return (
    <div className="cw-root" data-phase={model.phase}>
      <DockDots dots={dockFlights.dots} />
      <ActionOrb orb={actionOrb.orb} />
      {!atHome && (
        <div className="cw-orb-flying" style={{ left: orbAt.x - ORB / 2, top: orbAt.y - ORB / 2 }} aria-hidden="true">
          <span className="voice-orb is-working"><span className="voice-orb__fill" /><OrbIcon icon={brandIcon} /></span>
        </div>
      )}
      <div
        ref={shellRef}
        className={`cw-shell${atHome ? ' is-home' : ''}${place.orbLeft ? ' is-left' : ''}${place.cardsBelow ? ' is-top' : ''}${atHome ? '' : ' is-away'}`}
        style={place.style}
      >
        {answerShows && (
          <section key={`${answerKey}|${model.phase}`} className="cw-answer fades-out" style={fadeStyle(answerMs)} aria-live="polite" aria-label={t('answer.label')}>{model.answer}</section>
        )}
        {model.confirm && <ConfirmPill key={model.confirm.id} confirm={model.confirm} onAnswer={answerConfirm} onHover={hoverConfirm} />}
        {dockHover.open && (
          <DockPanel id="cw-dock" items={dock} onRestore={(item) => void restoreDocked(item)} onClose={closeDocked} onEnter={dockHover.enter} onLeave={dockHover.leave} onEscape={() => { orbRef.current?.focus(); dockHover.close(); }} />
        )}
        <div className="cw-row">
          {/* The caption slot: one line, beside the widget, never moving it (it is out of the flow).
              Over the bubble, its centre on the bubble's; with the orb alone, lined up with the orb. */}
          {!pillShows && captionSlot}
          {pillShows && (
            <div className="cw-pill-wrap">
              {captionSlot}
              <div className={`cw-pill${model.connecting ? ' is-opening' : ''}${inCall ? ' has-controls' : ''}`}>
                {model.typing ? (
                  <form className="cw-type" onSubmit={sendTyped}>
                    <input /* ds-ignore: borderless field inside the pill; field styling would break it */
                      ref={inputRef}
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Escape') { setDraft(''); dispatch({ type: 'type_close' }); } }}
                      placeholder={t(PC ? 'type.placeholderPc' : 'type.placeholder')}
                      aria-label={t('type.label')}
                      maxLength={2000}
                    />
                  </form>
                ) : (
                  // The wave is always there in a call, still when no one speaks: the bubble keeps its size.
                  <span className="cw-waves"><VoiceWaves meters={callMeters} active={speaking} /></span>
                )}
                {inCall && (
                  <div className="cw-controls" role="group" aria-label={t('call.controls')}>
                    {/* Stop's place is kept while no task runs, so nothing beside it moves when one starts. */}
                    <Tooltip content={t('call.stopTask')}>
                      <Button
                        variant="subtle" icon size="xxs"
                        className={`cw-ctl cw-ctl--task${taskRuns ? '' : ' is-reserved'}`}
                        onClick={() => computerControl.callControl('stop_task')}
                        aria-label={t('call.stopTask')}
                        disabled={!taskRuns}
                        aria-hidden={taskRuns ? undefined : true}
                        tabIndex={taskRuns ? undefined : -1}
                      >
                        {Ico.stop(12)}
                      </Button>
                    </Tooltip>
                    <Tooltip content={micOn ? t('call.mute') : t('call.unmute')}>
                      <Button
                        variant="subtle" icon size="xxs"
                        className={`cw-ctl${micOn ? '' : ' is-off'}`}
                        onClick={() => computerControl.callControl(micOn ? 'mic_off' : 'mic_on')}
                        aria-pressed={!micOn}
                        aria-label={micOn ? t('call.mute') : t('call.unmute')}
                      >
                        {micOn ? Ico.mic(14) : Ico.micOff(14)}
                      </Button>
                    </Tooltip>
                    <Tooltip content={t('call.end')}>
                      <Button variant="subtle" icon size="xxs" className="cw-ctl cw-ctl--end" onClick={() => talkAction('click')} aria-label={t('call.end')}>
                        {Ico.close(12)}
                      </Button>
                    </Tooltip>
                  </div>
                )}
              </div>
            </div>
          )}
          <Button
            ref={orbRef}
            type="button"
            className={`voice-orb cw-orb${model.phase === 'thinking' || model.phase === 'working' ? ' is-working' : ''}${dockFlights.absorbing || actionOrb.merging ? ' is-absorbing' : ''}`}
            data-phase={model.connecting ? 'connecting' : model.phase}
            data-call={callOn ? 'on' : 'off'}
            data-boot={boot.stage}
            aria-label={`${model.typing ? t('orb.closeType') : t('orb.type')}${dock.length ? `. ${t('dock.label', { count: dock.length })}` : ''}`}
            // The dock's list unfurls on hover or focus; Escape folds it.
            aria-expanded={dock.length ? dockHover.open : undefined}
            aria-controls={dock.length && dockHover.open ? 'cw-dock' : undefined}
            onPointerEnter={dockHover.enter}
            onPointerLeave={dockHover.leave}
            onFocus={dockHover.enter}
            onKeyDown={(e) => { if (e.key === 'Escape') dockHover.close(); }}
            // Keep the native hint on the draggable orb.
            title={voiceOk ? t('orb.dragHintVoice') : t('orb.dragHint')}
            onClick={onOrbClick}
            onPointerDown={onOrbPointerDown}
            onPointerMove={onOrbPointerMove}
            onPointerUp={onOrbPointerUp}
            onPointerCancel={() => { drag.current = null; }}
            onContextMenu={onOrbContextMenu}
          >
            <span className="cw-ring" aria-hidden="true" />
            <span className="cw-ring cw-ring--2" aria-hidden="true" />
            <span className="voice-orb__fill" aria-hidden="true" />
            <OrbBootRing stage={boot.stage} still={boot.still} />
            <OrbIcon icon={brandIcon} />
            {dock.length > 0 && <span className="cw-pip" aria-hidden="true">{dock.length}</span>}
          </Button>
        </div>
      </div>
    </div>
  );
}
