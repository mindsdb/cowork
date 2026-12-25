// ChatCardShell — a notice in the transcript: one thing that went wrong or
// changed at that point, on one row with its fix. What stays true until it is
// resolved goes on the composer lip (LipFrame), and what the agent waits on
// the person to decide is a DecisionCard.
//
//   <ChatCardShell title="The answer was cut off" actions={{ primary }}>
//     The server stopped before it finished.
//   </ChatCardShell>

import type { HTMLAttributes, ReactNode } from 'react';
import { CircleAlert, type LucideIcon } from 'lucide-react';
import { Icon } from './ui/Icon';
import ActionBar, { type ActionBarProps, type ActionSpec } from './ui/ActionBar';
import NoticeText from './NoticeText';
import { cn } from '../lib/cn';

export interface ChatCardShellProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  title?: string;
  icon?: LucideIcon;
  /** Something broke, rather than changed: the icon turns the danger colour. */
  failed?: boolean;
  actions?: ActionBarProps | null;
  /** A quiet last line, such as a reference to quote. */
  footer?: ReactNode;
}

export interface CardButton extends ActionSpec {
  primary?: boolean;
}

/*
 * A caller's flat button list in ActionBar's hierarchy: the button marked
 * `primary` is the main action, the next is the quiet secondary, and any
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
    overflow: rest.map((b) => ({ label: b.label, onClick: b.onClick, disabled: b.disabled || b.busy })),
  };
}

export default function ChatCardShell({
  title, icon = CircleAlert, failed = false, actions, footer, className, children, ...rest
}: ChatCardShellProps) {
  return (
    <div
      className={cn('chat-card-shell flex items-start gap-2.5 rounded-xl bg-surface-2 px-3 py-2.5 font-body text-sm', className)}
      data-state={failed ? 'failed' : undefined}
      {...rest}
    >
      <Icon of={icon} size={14} className={cn('mt-[5px] shrink-0', failed ? 'text-danger' : 'text-ink-3')} aria-hidden />
      <div className="flex min-w-0 flex-1 flex-wrap items-start gap-x-3 gap-y-1.5">
        <div className="min-w-0 flex-[1_1_240px] pt-0.5 leading-normal text-ink-3 [overflow-wrap:anywhere]">
          <NoticeText title={title}>{children}</NoticeText>
          {footer && <div className="mt-1 text-xs text-ink-4">{footer}</div>}
        </div>
        {actions && <ActionBar className="ml-auto" size="xs" emphasis="outlined" {...actions} />}
      </div>
    </div>
  );
}
