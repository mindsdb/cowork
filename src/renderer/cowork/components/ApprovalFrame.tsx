// ApprovalFrame — one thing the agent asks permission to do: a command, a file
// change, a site, a browser step. Chat and Code Mode fill it from their own
// server's request; the layout and the words Allow once and Deny are shared.
//
// A standing permission sits in the menu. One with a `confirm` asks once more:
// the card then says what it covers, and no shortcut confirms it.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import DecisionCard, { type DecisionCardProps } from './DecisionCard';
import { Icon } from './ui/Icon';
import type { MenuItem } from './ui/Menu';
import { useTranslation } from '../../lib/i18n';

export interface StandingPermission {
  label: string;
  onAllow: () => void;
  confirm?: { question: string; detail: ReactNode };
}

export interface ApprovalFrameProps extends Pick<DecisionCardProps, 'label' | 'error' | 'className'> {
  /** The request's id: a new request starts at its first step. */
  id: string;
  icon: LucideIcon;
  /** What runs if allowed. */
  request?: ReactNode;
  question: ReactNode;
  /** Where it happens: a folder, a site. */
  where?: ReactNode;
  /** What to know before allowing it. */
  note?: ReactNode;
  /** Anything else allowing it grants. */
  children?: ReactNode;
  busy?: boolean;
  /** Focus the card, with Enter for Allow once and Escape for Deny. */
  shortcuts?: boolean;
  onAllow: () => void;
  onDeny: () => void;
  standing?: StandingPermission | null;
  overflow?: MenuItem[];
}

export default function ApprovalFrame({
  id, icon, request, question, where, note, children, busy = false, shortcuts = false,
  onAllow, onDeny, standing, overflow = [], ...card
}: ApprovalFrameProps) {
  const { t } = useTranslation('chat');
  const bodyRef = useRef<HTMLDivElement>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const confirm = confirmingId === id ? standing?.confirm : undefined;
  const confirming = !!confirm;
  // The menu that opened this step is gone, so focus returns to the card.
  useEffect(() => {
    if (confirming) bodyRef.current?.closest('section')?.focus({ preventScroll: true });
  }, [confirming]);
  const back = () => setConfirmingId(null);
  const unlessBusy = (answer: () => void) => () => { if (!busy) answer(); };
  return (
    <DecisionCard
      {...card}
      takesFocus={shortcuts}
      question={<h2 className="m-0 inline text-sm font-normal">{confirm ? confirm.question : question}</h2>}
      aside={where}
      onEscape={shortcuts ? (confirm ? back : unlessBusy(onDeny)) : undefined}
      onEnter={shortcuts && !confirm ? unlessBusy(onAllow) : undefined}
      actions={confirm ? {
        secondary: { label: t('approval.back'), disabled: busy, shortcut: shortcuts ? 'Escape' : undefined, onClick: back },
        primary: { label: t('approval.alwaysAllow'), disabled: busy, tone: 'danger', onClick: standing?.onAllow },
      } : {
        secondary: { label: t('approval.deny'), disabled: busy, shortcut: shortcuts ? 'Escape' : undefined, onClick: onDeny },
        primary: { label: t('approval.allowOnce'), disabled: busy, shortcut: shortcuts ? 'Enter' : undefined, onClick: onAllow },
        overflow: [
          standing && { label: standing.label, disabled: busy, onClick: standing.confirm ? () => setConfirmingId(id) : standing.onAllow },
          ...overflow,
        ],
      }}
    >
      <div ref={bodyRef} tabIndex={-1} className="flex flex-col gap-2 [overflow-wrap:anywhere] focus:outline-none">
        {request && (
          <div className="flex min-w-0 gap-3">
            <Icon of={icon} size={16} className="mt-0.5 shrink-0 text-ink-3" />
            <div className="min-w-0 flex-1">{request}</div>
          </div>
        )}
        {children}
        {confirm ? confirm.detail : note && <p className="m-0 text-xs text-ink-3">{note}</p>}
      </div>
    </DecisionCard>
  );
}
