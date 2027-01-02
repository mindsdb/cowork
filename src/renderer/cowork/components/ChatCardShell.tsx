// ChatCardShell — the one frame for cards the agent drops into the transcript
// with something for the user to do: failure, billing and usage notices
// (ChatView's ActionCard), ask_user questions (AskUserCard), and the pointer
// to a connection form (MarkdownCode's data-vault-form card).
//
//   <ChatCardShell kind="Billing" title="Task stopped" actions={{ primary, secondary }}>
//     Your balance ran out before this task finished.
//   </ChatCardShell>
//
// "Quiet surface": a --surface-2 tint with no border, a small kind row, the
// title, the body, and the ActionBar on the trailing edge (one filled primary,
// one quiet secondary, the rest behind "…"). `kind={false}` drops the kind row where
// the card names itself, or no longer asks for anything.
//
// `state` is the one vocabulary every card speaks: pending, answered, denied,
// failed, expired. A settled card (answered, denied, expired) drops its
// actions and ends in a receipt line, an icon plus `receipt` or the state's
// own words. A failed card keeps its actions, since a retry is still a way
// forward, and its kind row turns the danger colour so it never reads as a
// finished answer. A pending card looks like a card with no state.

import { isValidElement, type HTMLAttributes, type ReactNode } from 'react';
import { Ban, Check, CircleAlert, Clock, MessageCircleQuestion, Plug } from 'lucide-react';
import { Icon } from './ui/Icon';
import ActionBar, { type ActionBarProps, type ActionSpec } from './ui/ActionBar';
import { cn } from '../lib/cn';
import { useTranslation } from '../../lib/i18n';

type Tone = 'notice' | 'question' | 'connection';

// `labelKey` is a chat-namespace key, translated at render.
const TONES: Record<Tone, { icon: typeof CircleAlert; labelKey: string }> = {
  notice: { icon: CircleAlert, labelKey: 'cardShell.notice' },
  question: { icon: MessageCircleQuestion, labelKey: 'cardShell.question' },
  connection: { icon: Plug, labelKey: 'cardShell.connection' },
};

export type CardState = 'pending' | 'answered' | 'denied' | 'failed' | 'expired';

type SettledState = 'answered' | 'denied' | 'expired';

// How a settled card ended: its receipt's icon and default words.
const SETTLED_STATES: Record<SettledState, { icon: typeof CircleAlert; labelKey: string }> = {
  answered: { icon: Check, labelKey: 'cardShell.answered' },
  denied: { icon: Ban, labelKey: 'cardShell.declined' },
  expired: { icon: Clock, labelKey: 'cardShell.noLongerActive' },
};

/** A settled card is done: no actions, and a receipt says how it ended. */
export function isSettledCardState(state?: CardState | null): state is SettledState {
  return !!state && state in SETTLED_STATES;
}

export interface ChatCardShellProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  tone?: Tone;
  /** The kind row's label ("Billing", "Model", …); the tone's label when
      omitted, and no row at all when `false`. */
  kind?: ReactNode | false;
  title?: ReactNode;
  actions?: ActionBarProps | null;
  /** Below the actions and the receipt: anything else the card ends with. */
  footer?: ReactNode;
  /** Where the card is in its life. Omitted, the card has no state at all. */
  state?: CardState;
  /** The receipt line's words, in place of the state's own label. */
  receipt?: ReactNode;
}

export interface CardButton extends ActionSpec {
  primary?: boolean;
}

/*
 * A caller's flat button list in ActionBar's hierarchy: the button marked
 * `primary` is the filled action, the next is the quiet secondary, and any
 * further ones go behind "…". A lone button is the primary whether marked or
 * not: as a borderless secondary on the tint it would read as plain text.
 * An empty list gives no bar.
 */
export function cardActions(buttons: CardButton[] = []): ActionBarProps | null {
  if (!buttons.length) return null;
  const primary = buttons.length === 1 ? buttons[0] : buttons.find((b) => b.primary) || null;
  const [secondary = null, ...rest] = buttons.filter((b) => b !== primary);
  return {
    primary,
    secondary,
    overflow: rest.map((b) => ({ label: b.label, onClick: b.onClick, disabled: b.disabled || b.busy, offReason: b.offReason })),
  };
}

export default function ChatCardShell({
  tone = 'notice', kind, title, actions, footer, state, receipt, className, children, ...rest
}: ChatCardShellProps) {
  const { t } = useTranslation('chat');
  const { labelKey } = TONES[tone];
  // A failed card's kind row carries the alert glyph, whatever the tone.
  const icon = state === 'failed' ? CircleAlert : TONES[tone].icon;
  const label = t(labelKey);
  const end = isSettledCardState(state) ? SETTLED_STATES[state] : null;
  return (
    <div
      className={cn('chat-card-shell flex flex-col gap-2 rounded-xl bg-surface-2 px-4 py-3.5', className)}
      data-state={state}
      {...rest}
    >
      {kind !== false && (
        <div className={cn('flex items-center gap-1.5 font-body text-xs font-medium', state === 'failed' ? 'text-danger' : tone === 'question' ? 'text-accent-2' : 'text-ink-3')}>
          <Icon of={icon} size={14} />
          <span>{kind || label}</span>
        </div>
      )}
      {title && <div className="font-body text-base font-semibold leading-snug text-ink">{title}</div>}
      {children && <div className="font-body text-sm leading-relaxed text-ink-2">{children}</div>}
      {actions && !end && <ActionBar className="mt-1 flex-wrap" size="sm" {...actions} />}
      {(end || (state === 'failed' && receipt)) && (
        // A worded receipt is one short caption line, so the icon centres on
        // it. A caller's node (AskUserCard's answer, in body text) can wrap,
        // so the icon sits on its first line instead.
        <div className={cn('chat-card-shell__receipt flex gap-1.5 font-body text-xs text-ink-4', isValidElement(receipt) ? 'items-start' : 'items-center')}>
          {end && <Icon of={end.icon} size={14} className={cn('shrink-0', isValidElement(receipt) && 'mt-1')} aria-hidden />}
          <div className="min-w-0">{receipt ?? (end && t(end.labelKey))}</div>
        </div>
      )}
      {footer}
    </div>
  );
}
