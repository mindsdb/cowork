import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import { ExternalLink, MessageCircle, Minus, SendHorizontal, X } from 'lucide-react';
import { ArtifactInlinePreview } from '../cowork/components/artifact/ArtifactInlinePreview';
import { onWidgetFill, onWidgetFold, onWidgetProgress, widgetWindow, type HudEntry, type WidgetProgress } from '../platform/host';
import { StepGlyph } from '../cowork/components/steps/stepIcons';
import { TextDots } from '../cowork/components/steps/StepRow';
import { progressShare } from '../../shared/widget-dock';
import { useTranslation } from '../lib/i18n';

/** The card main put in the page's query: the artifact to show and its title. */
export interface WidgetPageCard { title: string; artifact: { path: string; mtime?: number; draftUrl?: string }; generating?: boolean }

/** The card from `?card=<json>`, or null when it's missing or not one. */
export function cardFromSearch(search: string): WidgetPageCard | null {
  try {
    const raw = new URLSearchParams(search).get('card');
    const card = raw ? (JSON.parse(raw) as Partial<WidgetPageCard>) : null;
    // A generating widget (W4) has no artifact yet: its title, and the task's progress as it comes.
    if (card?.generating === true) return { title: typeof card.title === 'string' ? card.title.slice(0, 200) : '', artifact: { path: '' }, generating: true };
    if (!card || typeof card.artifact?.path !== 'string' || !card.artifact.path) return null;
    return { title: typeof card.title === 'string' ? card.title.slice(0, 200) : '', artifact: { path: card.artifact.path, ...(typeof card.artifact.mtime === 'number' ? { mtime: card.artifact.mtime } : {}), ...(typeof card.artifact.draftUrl === 'string' ? { draftUrl: card.artifact.draftUrl } : {}) } };
  } catch {
    return null;
  }
}

/* The frame may grow this tall; main fits the window to the page, up to 80% of the screen, and it scrolls past that. */
const FRAME_MOST = 4000;

/**
 * The HUD panel around a widget (ENG-5836, the owner's "put some love into it"): corner brackets, a header strip to
 * drag the window by (a status dot, the title in small caps, icon buttons: ask, open in Cowork, close), the ask row
 * under it, and the widget. `contentRef` measures what the window should fit.
 */
/* W3: how fast a change said by voice is typed into the ask row (the person sees the words go in). */
export const FILL_CHAR_MS = 18;
const reducedMotion = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* − (the owner's dock): the panel folds into a glowing dot (corners in, a scan sweep, the title flickering out), then
   main hides the window and the orb's window flies the dot into the orb. Shown again, it unfolds. */
export const FOLD_MS = 460;
const FADE_FOLD_MS = 150;
/** How the panel is folding: away into its dot, back out of it, or not at all. */
type Fold = 'none' | 'folding' | 'folded' | 'unfolding';

/* The header strip moves the window by hand (the owner: a click on a drag region brought Cowork forward): a press
   that moves 3 px or more drags; a double-click opens the widget in Cowork; a single click does nothing. */
const DRAG_PX = 3;
function useHeaderDrag() {
  const drag = useRef<{ id: number; x: number; y: number; moving: boolean } | null>(null);
  const pending = useRef({ dx: 0, dy: 0, frame: 0 });
  const flush = () => {
    const p = pending.current;
    p.frame = 0;
    if (!p.dx && !p.dy) return;
    void widgetWindow('move', { dx: p.dx, dy: p.dy });
    p.dx = 0; p.dy = 0;
  };
  return {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
      drag.current = { id: e.pointerId, x: e.screenX, y: e.screenY, moving: false };
      e.currentTarget.setPointerCapture?.(e.pointerId);
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      const dx = e.screenX - d.x;
      const dy = e.screenY - d.y;
      if (!d.moving && Math.hypot(dx, dy) < DRAG_PX) return;
      d.moving = true;
      d.x = e.screenX; d.y = e.screenY;
      pending.current.dx += dx; pending.current.dy += dy;
      if (!pending.current.frame) pending.current.frame = requestAnimationFrame(flush);
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => { if (drag.current?.id === e.pointerId) drag.current = null; },
    onDoubleClick: (e: ReactMouseEvent<HTMLElement>) => { if (!(e.target as HTMLElement).closest('button')) void widgetWindow('open'); },
  };
}

export function WidgetChrome({ title, children, contentRef, askable = true, status = 'live', fill = false }: { title: string; children: ReactNode; contentRef?: RefObject<HTMLDivElement | null>; askable?: boolean; status?: 'live' | 'working' | 'failed'; fill?: boolean }) {
  const { t } = useTranslation('computer');
  const header = useHeaderDrag();
  const [fold, setFold] = useState<Fold>('none');
  const minimize = () => {
    if (fold !== 'none') return;
    setFold('folding');
    setTimeout(() => { setFold('folded'); void widgetWindow('minimize'); }, reducedMotion() ? FADE_FOLD_MS : FOLD_MS);
  };
  // "Minimize the widget" by voice: the same fold as its −.
  const minimizeRef = useRef(minimize);
  useEffect(() => { minimizeRef.current = minimize; });
  useEffect(() => onWidgetFold(() => minimizeRef.current()), []);
  // Shown again (the dock, or "show the widget again"): it unfolds out of its dot.
  useEffect(() => {
    if (fold !== 'folded') return undefined;
    const shown = () => {
      if (document.visibilityState !== 'visible') return;
      setFold('unfolding');
      setTimeout(() => setFold('none'), reducedMotion() ? FADE_FOLD_MS : FOLD_MS);
    };
    document.addEventListener('visibilitychange', shown);
    return () => document.removeEventListener('visibilitychange', shown);
  }, [fold]);
  // 'click': the person opened the row (the window takes focus, the keys go to it); 'voice': main typed a change in.
  const [asking, setAsking] = useState<false | 'click' | 'voice'>(false);
  const [text, setText] = useState('');
  const fieldRef = useRef<HTMLInputElement>(null);
  // W2 (the owner's 03:50: the ask icon did nothing): the panel never takes focus by itself, so the row the person
  // opened asks main for it, and gives it back when it closes. A row main filled by voice never takes focus.
  useEffect(() => {
    if (asking !== 'click') return undefined;
    void widgetWindow('focus').then(() => fieldRef.current?.focus());
    return () => { void widgetWindow('blur'); };
  }, [asking]);
  // W3: a change said by voice: typed into the row where the person sees it, then sent to the widget's task. With
  // send: false it is only typed, and stays in the row for the person to send or change.
  useEffect(() => onWidgetFill(({ text: said, send: sendIt }) => {
    const words = String(said || '').trim();
    if (!words) return;
    setAsking('voice');
    let n = reducedMotion() ? words.length : 0;
    setText(words.slice(0, n));
    const send = () => { if (sendIt === false) return; void widgetWindow('ask', { text: words, task: true }); setText(''); setAsking(false); };
    if (n >= words.length) { setTimeout(send, 400); return; }
    const timer = setInterval(() => {
      n += 1;
      setText(words.slice(0, n));
      if (n >= words.length) { clearInterval(timer); setTimeout(send, 400); }
    }, FILL_CHAR_MS);
  }), []);
  const ask = (e: FormEvent) => {
    e.preventDefault();
    const words = text.trim();
    if (!words) return;
    void widgetWindow('ask', { text: words });
    setText('');
    setAsking(false);
  };
  return (
    <main className={`aw-panel${fold === 'none' ? '' : ` aw-panel--${fold}`}${reducedMotion() ? ' aw-panel--still' : ''}`} data-fold={fold}>
      <span className="aw-sweep" aria-hidden="true" />
      <span className="aw-corner aw-corner--tl" aria-hidden="true" />
      <span className="aw-corner aw-corner--tr" aria-hidden="true" />
      <span className="aw-corner aw-corner--bl" aria-hidden="true" />
      <span className="aw-corner aw-corner--br" aria-hidden="true" />
      <div ref={contentRef} className="aw-content">
        {/* A drag moves the window; a double-click opens it in Cowork (the ↗ button does too); a click does nothing. */}
        <header className="aw-header" data-testid="widget-header" {...header}>
          <span className={`aw-dot${status === 'working' ? ' aw-dot--working' : status === 'failed' ? ' aw-dot--failed' : ''}`} aria-hidden="true" />
          <h1 className="aw-title" title={title}>{title}</h1>
          <span className="aw-actions">
            {askable && <button type="button" className="aw-icon" aria-label={t('widgetWindow.ask')} title={t('widgetWindow.ask')} aria-pressed={Boolean(asking)} onClick={() => setAsking((a) => (a ? false : 'click'))}><MessageCircle aria-hidden="true" /></button>}
            <button type="button" className="aw-icon" aria-label={t('widgetWindow.open')} title={t('widgetWindow.open')} onClick={() => { void widgetWindow('open'); }}><ExternalLink aria-hidden="true" /></button>
            <button type="button" className="aw-icon" aria-label={t('widgetWindow.minimize')} title={t('widgetWindow.minimize')} onClick={minimize}><Minus aria-hidden="true" /></button>
            <button type="button" className="aw-icon" aria-label={t('widgetWindow.close')} title={t('widgetWindow.close')} onClick={() => { void widgetWindow('close'); }}><X aria-hidden="true" /></button>
          </span>
        </header>
        {askable && asking && (
          <form className={`aw-ask${asking === 'voice' ? ' aw-ask--voice' : ''}`} onSubmit={ask}>
            <span className="aw-ask-mark" aria-hidden="true">&gt;</span>
            <input
              ref={fieldRef}
              className="aw-field"
              value={text}
              onChange={(e) => setText(e.target.value)}
              readOnly={asking === 'voice'}
              onKeyDown={(e) => { if (e.key === 'Escape') { setText(''); setAsking(false); } }}
              placeholder={t('widgetWindow.askPlaceholder')}
              aria-label={t('widgetWindow.ask')}
            />
            <button type="submit" className="aw-icon" aria-label={t('widgetWindow.askSend')} title={t('widgetWindow.askSend')}><SendHorizontal aria-hidden="true" /></button>
          </form>
        )}
        <div className={`aw-body${fill ? ' aw-body--fill' : ''}`}>{children}</div>
      </div>
    </main>
  );
}

/**
 * An entry of the generating HUD (the owner's retest: one entry per step that grows in place, as the chat's step
 * timeline): its key, its kind and glyph (the chat's own), its words, how it stands, and when it first came.
 */
export interface HudLine { key: string; t: number; text: string; kind: HudEntry['kind']; icon: string; status: HudEntry['status'] }
const clock = (t: number) => new Date(t).toISOString().slice(11, 19);
// How full the progress bar is after `n` steps (the dock's mini bars read the same).
export { progressShare };

/** A list that follows its newest entry while the person is at its bottom; scrolled up, it stays where they are. */
function useStickToBottom(dep: unknown) {
  const ref = useRef<HTMLOListElement>(null);
  const stuck = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, [dep]);
  // An entry that grows in place, wraps once the fonts land, or animates in changes the height after the render: the
  // list follows on the next frame after any of it (the owner's screenshot: the newest step cut off below the fold).
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let frame = 0;
    const follow = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; if (stuck.current) el.scrollTop = el.scrollHeight; });
    };
    const grew = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(follow);
    const changed = typeof MutationObserver === 'undefined' ? null : new MutationObserver(follow);
    grew?.observe(el);
    for (const li of el.children) grew?.observe(li);
    changed?.observe(el, { childList: true, subtree: true, characterData: true });
    return () => { grew?.disconnect(); changed?.disconnect(); if (frame) cancelAnimationFrame(frame); };
  }, [dep]);
  const onScroll = () => {
    const el = ref.current;
    if (el) stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
  };
  return { ref, onScroll };
}

/**
 * W4 (the owner's 03:50 smoke test): the widget's window while it is being made: the task's own progress as a HUD
 * stream (monospaced), a scan accent, a pulsing status dot and a bar; the real widget loads in its place.
 * On failure: the reason, and the close button.
 */
/** The HUD stream: the bar while it works, the steps as a timeline, and on failure the reason with one button. */
function HudStream({ lines, failed, action }: { lines: HudLine[]; failed: string; action: { label: string; run: () => void } }) {
  const { t } = useTranslation('computer');
  const share = progressShare(lines.length);
  const { ref, onScroll } = useStickToBottom(lines);
  return (
    <>
      <div className="aw-gen-scan" aria-hidden="true" />
      {!failed && (
        <div className="aw-gen-bar" role="progressbar" aria-label={t('widgetWindow.generating')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}>
          <span style={{ width: `${Math.round(share * 100)}%` }} />
        </div>
      )}
      {lines.length > 0 && <span className="aw-gen-time">{clock(lines[0].t)}</span>}
      <ol className="aw-gen-lines" ref={ref} onScroll={onScroll} data-testid="widget-hud-lines">
        {!lines.length && !failed && <li className="aw-gen-line aw-gen-line--idle"><span className="aw-gen-time">--:--:--</span>{t('widgetWindow.waiting')}</li>}
        {lines.map((l, i) => {
          const status = shownStatus(l, i === lines.length - 1, Boolean(failed));
          return (
            <li key={l.key} className={`aw-gen-line aw-gen-line--${l.kind}`} data-status={status} title={clock(l.t)}>
              <span className="aw-gen-glyph" aria-hidden="true">{l.icon ? <StepGlyph name={l.icon} size={12} /> : <span className="aw-gen-tick" />}</span>
              <span className="aw-gen-text">{lineText(l.text, status)}{status === 'running' && <TextDots />}</span>
            </li>
          );
        })}
      </ol>
      {failed && (
        <div className="aw-gen-failed" role="alert">
          <p>{failed}</p>
          <button type="button" className="aw-gen-close" onClick={action.run}>{action.label}</button>
        </div>
      )}
    </>
  );
}

/* Only the newest entry can still be running (the owner's screenshot: "Loading the … skill.." kept its dots after a
   later step began); on a failure none is. */
export const shownStatus = (l: HudLine, newest: boolean, failed: boolean): HudLine['status'] => (l.status === 'running' && (!newest || failed) ? 'done' : l.status);
/* An entry's words without dots of their own at the end: the running one gets the animated dots, a done one none
   ("Loading the skill..", "Building it…"). One sentence's period stays. */
export const lineText = (text: string, status: HudLine['status']) => {
  const t = String(text || '');
  if (!/(?:\.{2,}|…)\s*$/.test(t) && !(status === 'running' && /\.\s*$/.test(t))) return t;
  return t.replace(/\s*(?:\.{2,}|…|\.)\s*$/, '');
};

/**
 * A progress update as the HUD keeps it: a step's entry put in place by its key (its words and how it stands
 * change, its time stays the first), an older shell's line added, or the failure's reason.
 */
export const withUpdate = (was: { lines: HudLine[]; failed: string }, u: WidgetProgress, failedText: string) => {
  if (u.status === 'failed' && !u.entry) return { ...was, failed: String(u.reason || failedText) };
  const t = u.t ?? Date.now();
  if (u.entry) {
    const e = u.entry;
    const at = was.lines.findIndex((l) => l.key === e.key);
    if (at >= 0) return { ...was, lines: was.lines.map((l, i) => (i === at ? { ...l, text: e.text, kind: e.kind, icon: e.icon, status: e.status } : l)) };
    // The same message again right after itself (its message and final steps both carry it): one entry.
    const prev = was.lines.at(-1);
    if (prev && e.kind === 'message' && prev.kind === 'message' && prev.text.trim() === String(e.text || '').trim()) return { ...was, lines: was.lines.map((l, i) => (i === was.lines.length - 1 ? { ...l, status: e.status } : l)) };
    return { ...was, lines: [...was.lines, { key: e.key, t, text: e.text, kind: e.kind, icon: e.icon, status: e.status }].slice(-60) };
  }
  const line = String(u.line || '').trim();
  return line ? { ...was, lines: [...was.lines, { key: `line-${t}-${was.lines.length}`, t, text: line, kind: 'other' as const, icon: '', status: 'done' as const }].slice(-60) } : was;
};
const failedTitle = (title: string) => title.replace(/\s*\/\/\s*(?:COMPILING|UPDATING)$/i, ' // FAILED');

/**
 * W4 (the owner's 03:50 smoke test): the widget's window while it is being made: the task's own progress as a HUD
 * stream (monospaced, timestamped), a scan accent, a pulsing status dot and a bar; the real widget loads in its place.
 * On failure: the reason, and the close button.
 */
export function GeneratingWidget({ title }: { title: string }) {
  const { t } = useTranslation('computer');
  const [hud, setHud] = useState<{ lines: HudLine[]; failed: string }>({ lines: [], failed: '' });
  useEffect(() => onWidgetProgress((u: WidgetProgress) => setHud((was) => withUpdate(was, u, t('widgetWindow.failed')))), [t]);
  return (
    <WidgetChrome title={hud.failed ? failedTitle(title) : title} askable={false} status={hud.failed ? 'failed' : 'working'} fill>
      <section className={`aw-gen${hud.failed ? ' aw-gen--failed' : ''}`} aria-live="polite" data-testid="widget-generating">
        <HudStream lines={hud.lines} failed={hud.failed} action={{ label: t('widgetWindow.close'), run: () => { void widgetWindow('close'); } }} />
      </section>
    </WidgetChrome>
  );
}

/* A height that flips back to one asked a moment ago (a scrollbar that comes and goes as the window fits, the owner's
   dev app froze at 05:44) settles on the larger of the two, once, and then asks nothing more until the page changes
   by itself. `asked`: the heights asked lately, newest last (kept here). Null: nothing to ask. */
export function settleFit(asked: { height: number; at: number }[], height: number, now: number): number | null {
  const lately = asked.filter((a) => now - a.at < 1000);
  asked.splice(0, asked.length, ...lately);
  const flips = lately.filter((a) => Math.abs(a.height - height) < 2).length;
  if (flips >= 2) return null;
  const answer = flips === 1 ? Math.max(height, ...lately.map((a) => a.height)) : height;
  if (lately.at(-1)?.height === answer) return null;
  asked.push({ height: answer, at: now });
  return answer;
}

/** The widget in its own window: the HUD panel around its live frame. The window's height follows the content's. */
export default function ArtifactWidget({ card }: { card: WidgetPageCard | null }) {
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = contentRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    let last = 0;
    const asked: { height: number; at: number }[] = [];
    // The panel's natural height: the header, the ask row when open, and the whole widget (not the scroll box it
    // sits in), plus the panel's borders.
    const natural = (c: Element) => (c.classList.contains('aw-body') ? (c.firstElementChild as HTMLElement | null)?.scrollHeight ?? 0 : (c as HTMLElement).offsetHeight);
    const fit = () => {
      const height = Math.ceil([...el.children].reduce((sum, c) => sum + natural(c), 0)) + 2;
      if (height <= 2 || Math.abs(height - last) < 2) return;
      const settled = settleFit(asked, height, Date.now());
      if (settled === null) return;
      last = settled;
      void widgetWindow('fit', { height: settled });
    };
    const watch = new ResizeObserver(fit);
    const observeAll = () => {
      watch.disconnect();
      for (const c of el.children) { watch.observe(c); if (c.firstElementChild) watch.observe(c.firstElementChild); }
      fit();
    };
    // The ask row opening or closing changes what there is to fit.
    const rows = new MutationObserver(observeAll);
    rows.observe(el, { childList: true });
    observeAll();
    return () => { watch.disconnect(); rows.disconnect(); };
  }, [card]);
  if (!card) return null;
  if (card.generating) return <GeneratingWidget title={card.title} />;
  return <LiveWidget card={card} contentRef={contentRef} />;
}

/**
 * A widget on screen. A change to it (said by voice, or asked in its row) lays the HUD over it at once: the change as
 * the title, the task's progress streaming; the new version replaces the page when it lands (main reloads it). On
 * failure the reason shows over the widget, which stays as it was.
 */
function LiveWidget({ card, contentRef }: { card: WidgetPageCard; contentRef: RefObject<HTMLDivElement | null> }) {
  const { t } = useTranslation('computer');
  const [update, setUpdate] = useState<{ title: string; lines: HudLine[]; failed: string } | null>(null);
  useEffect(() => onWidgetProgress((u: WidgetProgress) => {
    if (u.overlay === 'start') { setUpdate({ title: String(u.title || '').slice(0, 200), lines: [], failed: '' }); return; }
    setUpdate((was) => (was ? { ...was, ...withUpdate(was, u, t('widgetWindow.updateFailed')) } : was));
  }), [t]);
  const title = update ? (update.failed ? failedTitle(update.title || card.title) : update.title || card.title) : card.title;
  return (
    <WidgetChrome title={title} contentRef={contentRef} status={update ? (update.failed ? 'failed' : 'working') : 'live'} askable={!update || Boolean(update.failed)}>
      <div className="aw-live">
        <ArtifactInlinePreview artifact={{ ...card.artifact, display: 'widget' }} title={card.title} maxHeight={FRAME_MOST} />
        {update && (
          <section className={`aw-gen aw-gen--over${update.failed ? ' aw-gen--failed' : ''}`} aria-live="polite" data-testid="widget-updating">
            <HudStream lines={update.lines} failed={update.failed} action={{ label: t('widgetWindow.dismiss'), run: () => setUpdate(null) }} />
          </section>
        )}
      </div>
    </WidgetChrome>
  );
}
