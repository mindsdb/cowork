import type { HTMLAttributes, ReactNode } from 'react';
import { X } from 'lucide-react';
import { Icon } from './ui/Icon';

// The callout tucked behind a composer's top edge: chat's usage bar and Code's
// composer lip. Full copy, every action as a link, and a close button.
//
// Colors use the pre-mixed -bg/-border/-text tokens (see Alert.tsx for why
// `bg-warning/10` cannot work against a var() color). The dark theme's status
// -bg tokens are translucent, and the conversation scrolls behind the bar, so
// each status tone paints its tint as an image over the solid page colour.
const TONE: Record<string, string> = {
  neutral: 'bg-surface border-[color:var(--border-01)] text-ink-2',
  info: 'bg-bg bg-[image:linear-gradient(var(--info-bg),var(--info-bg))] border-info-border text-info-text',
  warning: 'bg-bg bg-[image:linear-gradient(var(--warning-bg),var(--warning-bg))] border-warning-border text-warning-text',
  danger: 'bg-bg bg-[image:linear-gradient(var(--danger-bg),var(--danger-bg))] border-danger-border text-danger-text',
};

// A title runs into its body, so it ends as a sentence.
const sentence = (title: string) => (title && !/[.!?…]$/.test(title) ? `${title}.` : title);

export type CalloutAction = { key: string; label: ReactNode; onClick: () => void; disabled?: boolean; expanded?: boolean };

type UsageCalloutProps = Omit<HTMLAttributes<HTMLDivElement>, 'title'> & {
  tone?: string;
  title?: string;
  body?: string;
  actions?: CalloutAction[];
  extra?: ReactNode;
  onDismiss?: (() => void) | null;
  dismissLabel?: string;
  [data: `data-${string}`]: string | undefined;
};

/**
 * `actions`: `{ key, label, onClick, disabled?, expanded? }`, shown as links.
 * `extra` trails the links (Code's "+N"); `children` sits below them.
 */
export default function UsageCallout({ tone = 'warning', title, body, actions = [], extra = null, onDismiss = null, dismissLabel = '', className = '', children = null, ...rest }: UsageCalloutProps) {
  return (
    <div
      {...rest}
      // Tall enough to show the copy, then tucked under the composer: the
      // bottom padding is what the composer's rounded top covers.
      className={`usage-bar relative w-full rounded-t-[var(--r-xl)] border border-b-0 border-solid pl-4 ${onDismiss ? 'pr-9' : 'pr-4'} pt-2 pb-[22px] -mb-3.5 font-body text-13 leading-[1.45] [overflow-wrap:anywhere] ${TONE[tone] || TONE.warning} ${className}`}
    >
      {title && <span className="font-semibold">{sentence(title)}</span>}{title && body ? ' ' : null}
      {body && <span>{body}</span>}
      {(actions.length > 0 || extra) && (
        <span className="flex flex-wrap items-center gap-x-3 mt-0.5">
          {actions.map((a) => (
            <button
              key={a.key}
              type="button"
              onClick={a.onClick}
              disabled={a.disabled}
              aria-expanded={a.expanded}
              className="border-0 bg-transparent p-0 m-0 font-body text-13 font-semibold underline underline-offset-2 text-[color:inherit] cursor-pointer hover:opacity-80 disabled:cursor-default disabled:opacity-50"
            >{a.label}</button>
          ))}
          {extra}
        </span>
      )}
      {children}
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={dismissLabel}
          title={dismissLabel}
          className="absolute top-1 right-1.5 inline-flex items-center justify-center w-7 h-7 rounded-md border-0 bg-transparent text-[color:inherit] opacity-70 cursor-pointer hover:opacity-100 hover:bg-[rgba(127,127,127,0.12)]"
        >
          <Icon of={X} size={14} />
        </button>
      )}
    </div>
  );
}
