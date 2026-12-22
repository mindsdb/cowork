// <Takeover> — the one full-window screen. Two modes:
//   replace  a root screen with no app behind it (boot, setup error, service
//            down). Transparent, so the page background and gravity field show.
//   cover    a blocking overlay over the live app (OTA update): scrim + blur at
//            LAYERS.takeover, portaled to <body>. Everything else in <body> goes
//            inert and focus moves in, so keyboard and screen readers stay here.
//
// One column, one rule. The header (mark, title, one status line, aria-live) is
// centred; every block under it (progress, children, error, actions) fills the
// column and starts at its left edge. Spacing lives here, not in callers: 12 px
// inside the header, 24 px header to body and body to actions, 16 px between
// body blocks. The primary action is a full-width filled button with the
// secondary under it; tertiary is a centred text link, then the footer line.
// Width presets: message 400 (messages and forms), diagnostics 520 (logs).
// Two title sizes: lg for a full screen, sm for a status-only cover (an update
// in flight), where a display title would shout. Painted with the app tokens,
// so it follows light and dark. The top strip is the Mac window drag region;
// motion stops under reduced motion.
//
//   <Takeover title={t('shell.setupErrorTitle')} status={t('shell.setupErrorBody')}
//     actions={{ primary: { label: t('shell.retry'), onClick: retry, disabled: busy } }} />
//   <Takeover mode="cover" titleSize="sm" title={t('update.updating')} progress={{ kind: 'percent', value: 42 }} />
//   <Takeover title={…} progress={{ kind: 'steps', head: <>…</>, steps: [{ label: 'Install', state: 'done', note: 'Done' }] }} />
//
// A diagnostic screen without steps builds the same panel from its classes
// (takeover__panel, __panel-head, __panel-body, __panel-foot) around a
// <TakeoverLog>, so setup and a failed start read as one family.
import { useEffect, useId, useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, LoaderCircle, X } from 'lucide-react';
import Button from './Button';
import { Icon } from './Icon';
import OrbitMorph from './OrbitMorph.jsx';
import { LAYERS } from './Modal.jsx';
import { useNativeOverlay } from '../../lib/nativeOverlay';

export type TakeoverStepState = 'done' | 'current' | 'failed' | 'todo';
export type TakeoverProgress =
  | { kind: 'indeterminate' }
  | { kind: 'percent'; value: number }
  // Steps sit in one panel as a timeline: `head` is a quiet row above them (its
  // children split to the two ends), each row's `note` (its status text) sits at
  // the right, and `details` closes the panel off.
  | {
    kind: 'steps';
    steps: { label: ReactNode; state: TakeoverStepState; note?: ReactNode }[];
    head?: ReactNode;
    details?: ReactNode;
  };
/** `busy`: the action is running; disabled, with a spinner before its label. */
export interface TakeoverAction { label: ReactNode; onClick: () => void; disabled?: boolean; busy?: boolean }

export interface TakeoverProps {
  mode?: 'replace' | 'cover';
  title: ReactNode;
  titleSize?: 'lg' | 'sm';
  status?: ReactNode;
  mark?: ReactNode;
  progress?: TakeoverProgress | null;
  error?: ReactNode;
  actions?: { primary?: TakeoverAction; secondary?: TakeoverAction; tertiary?: TakeoverAction };
  footer?: ReactNode;
  width?: keyof typeof WIDTHS;
  children?: ReactNode;
}

const WIDTHS = { message: 400, diagnostics: 520 };

export default function Takeover({
  mode = 'replace', title, titleSize = 'lg', status, mark, progress, error, actions, footer, width = 'message', children,
}: TakeoverProps) {
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const cover = mode === 'cover';
  // The desktop browser pane is a native view that would draw over the cover.
  useNativeOverlay(cover);
  useEffect(() => (cover ? holdFocus(ref.current) : undefined), [cover]);
  const still = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const { primary, secondary, tertiary } = actions ?? {};

  const screen = (
    <div
      ref={ref}
      className={`takeover takeover--${mode}`}
      role={cover ? 'dialog' : undefined}
      aria-modal={cover || undefined}
      aria-labelledby={titleId}
      tabIndex={-1}
      style={cover ? { zIndex: LAYERS.takeover } : undefined}
    >
      <div className="titlebar-drag" />
      <div className="takeover__body" style={{ maxWidth: WIDTHS[width] }}>
        <header className="takeover__header">
          {/* The plain orb: idle draws no morphing glyph in the centre; the
              thinking-speed orbit keeps it reading as work in progress. */}
          {mark === undefined ? <OrbitMorph state="idle" orbitPeriodMs={1400} size={72} paused={still} /> : mark}
          <h1 id={titleId} className={`takeover__title takeover__title--${titleSize}`}>{title}</h1>
          <div className="takeover__status" role="status">{status}</div>
        </header>
        {progress && <Progress progress={progress} labelledBy={titleId} />}
        {children}
        {error && <div className="takeover__error" role="alert">{error}</div>}
        {(primary || secondary) && (
          <div className="takeover__actions">
            {primary && (
              <Button variant="primary" size="lg" block disabled={primary.disabled || primary.busy} aria-busy={primary.busy || undefined} onClick={primary.onClick}>
                {primary.busy && <Icon of={LoaderCircle} size={14} className="animate-spin motion-reduce:animate-none" />}
                {primary.label}
              </Button>
            )}
            {secondary && <Button size="lg" block disabled={secondary.disabled} onClick={secondary.onClick}>{secondary.label}</Button>}
          </div>
        )}
        {tertiary && (
          <button type="button" className="takeover__link" disabled={tertiary.disabled} onClick={tertiary.onClick}>
            {tertiary.label}
          </button>
        )}
        {footer && <div className="takeover__footer">{footer}</div>}
      </div>
    </div>
  );
  return cover ? createPortal(screen, document.body) : screen;
}

function Progress({ progress, labelledBy }: { progress: TakeoverProgress; labelledBy: string }) {
  if (progress.kind === 'steps') {
    return (
      <div className="takeover__panel">
        {progress.head && <div className="takeover__panel-head">{progress.head}</div>}
        <ol className="takeover__steps">
          {progress.steps.map((step, i) => (
            <li key={i} data-state={step.state} aria-current={step.state === 'current' ? 'step' : undefined}>
              <span className="takeover__step-mark" aria-hidden="true">
                {step.state === 'done' && <Icon of={Check} size={12} />}
                {step.state === 'failed' && <Icon of={X} size={12} />}
              </span>
              <span className="takeover__step-label">{step.label}</span>
              {step.note && <span className="takeover__step-note">{step.note}</span>}
            </li>
          ))}
        </ol>
        {progress.details}
      </div>
    );
  }
  const pct = progress.kind === 'percent' ? Math.round(Math.max(0, Math.min(100, progress.value))) : undefined;
  return (
    <div
      className="takeover__bar"
      role="progressbar"
      aria-labelledby={labelledBy}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      data-indeterminate={pct === undefined || undefined}
    >
      <span style={pct === undefined ? undefined : { width: `${pct}%` }} />
    </div>
  );
}

/** A raw log at the foot of a panel: fixed height, older lines fade under the
 *  top edge. It follows new output unless the reader scrolled up to look back. */
export function TakeoverLog({ text, empty }: { text: string; empty?: ReactNode }) {
  const ref = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    if (ref.current && follow.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [text]);
  const onScroll = () => {
    const el = ref.current;
    if (el) follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 4;
  };
  return (
    <div className="takeover__log">
      <pre ref={ref} role="log" aria-live="polite" onScroll={onScroll}>
        {text || <span className="takeover__log-empty">{empty}</span>}
      </pre>
    </div>
  );
}

// Everything else in <body> goes inert while a cover is up; both inertness and
// focus are put back when it goes.
function holdFocus(el: HTMLElement | null) {
  if (!el) return undefined;
  const before = document.activeElement as HTMLElement | null;
  const others = [...document.body.children].filter(
    (n): n is HTMLElement => n !== el && n instanceof HTMLElement && !n.inert,
  );
  for (const n of others) n.inert = true;
  el.focus();
  return () => {
    for (const n of others) n.inert = false;
    before?.focus?.();
  };
}
