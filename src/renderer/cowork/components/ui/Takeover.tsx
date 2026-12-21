// <Takeover> — the one full-window screen. Two modes:
//   replace  a root screen with no app behind it (boot, setup error, service
//            down). Transparent, so the page background and gravity field show.
//   cover    a blocking overlay over the live app (OTA update): scrim + blur at
//            LAYERS.takeover, portaled to <body>. Everything else in <body> goes
//            inert and focus moves in, so keyboard and screen readers stay here.
//
// Fixed anatomy, top to bottom: mark (the OrbitMorph orb unless you pass one, or
// null for none), title, one status line (aria-live), progress, children (a form),
// error (role="alert"), actions, footer. Width presets: message 380, form 420,
// diagnostics 560. titleSize="sm" is for a status-only screen (an update in
// flight), where a display-size title would shout. Painted with the app tokens, so it follows light and dark. The
// top strip is the Mac window drag region; motion stops under reduced motion.
//
//   <Takeover title={t('shell.setupErrorTitle')} status={t('shell.setupErrorBody')}
//     actions={{ primary: { label: t('shell.retry'), onClick: retry, disabled: busy } }} />
//   <Takeover mode="cover" titleSize="sm" title={t('update.updating')} progress={{ kind: 'percent', value: 42 }} />
//   <Takeover title={…} progress={{ kind: 'steps', steps: [{ label: 'Install', state: 'done' }] }} />
import { useEffect, useId, useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, X } from 'lucide-react';
import Button from './Button';
import { Icon } from './Icon';
import OrbitMorph from './OrbitMorph.jsx';
import { LAYERS } from './Modal.jsx';
import { useNativeOverlay } from '../../lib/nativeOverlay';

export type TakeoverStepState = 'done' | 'current' | 'failed' | 'todo';
export type TakeoverProgress =
  | { kind: 'indeterminate' }
  | { kind: 'percent'; value: number }
  | { kind: 'steps'; steps: { label: ReactNode; state: TakeoverStepState }[] };
export interface TakeoverAction { label: ReactNode; onClick: () => void; disabled?: boolean }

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
  width?: 'message' | 'form' | 'diagnostics';
  children?: ReactNode;
}

const WIDTHS = { message: 380, form: 420, diagnostics: 560 };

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
        {mark === undefined ? <OrbitMorph state="thinking" size={72} paused={still} /> : mark}
        <h1 id={titleId} className={`takeover__title takeover__title--${titleSize}`}>{title}</h1>
        <div className="takeover__status" role="status">{status}</div>
        {progress && <Progress progress={progress} labelledBy={titleId} />}
        {children}
        {error && <div className="takeover__error" role="alert">{error}</div>}
        {(primary || secondary) && (
          <div className="takeover__actions">
            {secondary && <Button size="lg" disabled={secondary.disabled} onClick={secondary.onClick}>{secondary.label}</Button>}
            {primary && <Button variant="primary" size="lg" disabled={primary.disabled} onClick={primary.onClick}>{primary.label}</Button>}
          </div>
        )}
        {tertiary && (
          <Button variant="subtle" size="sm" className="takeover__actions" disabled={tertiary.disabled} onClick={tertiary.onClick}>
            {tertiary.label}
          </Button>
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
      <ol className="takeover__steps">
        {progress.steps.map((step, i) => (
          <li key={i} data-state={step.state} aria-current={step.state === 'current' ? 'step' : undefined}>
            <span className="takeover__step-mark" aria-hidden="true">
              {step.state === 'done' && <Icon of={Check} size={12} />}
              {step.state === 'failed' && <Icon of={X} size={12} />}
            </span>
            {step.label}
          </li>
        ))}
      </ol>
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
