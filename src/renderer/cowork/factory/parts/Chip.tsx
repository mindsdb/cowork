/*
 * The chip: a 22px bordered label with a lead (a 12px icon, a 6px dot or the
 * effort meter) 5px before its value. Chips sit 6px apart, which is the gap
 * of the container that holds them, such as the dense row's chips column.
 * Four kinds build on it here: a property (an icon and a value), the
 * attention chip (the open asks, in amber), the Ultracode chip (in cyan, for
 * a Claude Code agent) and the access chip (a Codex engine agent's
 * permission mode). Each returns null where the boards show no chip.
 */
import { useId, type ComponentPropsWithRef, type ReactNode } from 'react';
import { Shield, type LucideIcon } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { isPermissionMode, PERMISSION_LABELS } from '../../code/permissions';
import { Icon } from '../../components/ui/Icon';
import { Tooltip } from '../../components/ui/Tooltip';
import { cn } from '../../lib/cn';
import type { AgentHarness } from '../inbox/inboxModel';
import './parts.css';

/* The chip's own props spread onto its span, so a Tooltip can make it its
   trigger. */
export interface ChipProps extends ComponentPropsWithRef<'span'> {
  lead?: ReactNode;
}

export function Chip({ lead, className, children, ...rest }: ChipProps) {
  return <span className={cn('factory-chip', className)} {...rest}>{lead}{children}</span>;
}

/* A chip's 12px lead icon, in the muted ink. */
export function ChipIcon({ icon }: { icon: LucideIcon }) {
  return <Icon of={icon} size={12} className="factory-chip__icon" />;
}

export interface PropertyChipProps {
  icon: LucideIcon;
  children: ReactNode;
}

/* An icon and a value, such as the terminal icon and "Claude Code · Opus 5.5",
   or the pull request icon and "PR #812". */
export function PropertyChip({ icon, children }: PropertyChipProps) {
  return <Chip lead={<ChipIcon icon={icon} />}>{children}</Chip>;
}

/* "2 asks" in amber with the Needs you dot, or nothing with no open ask. */
export function AttentionChip({ count }: { count: number }) {
  const { t } = useTranslation('factory');
  if (count <= 0) return null;
  return (
    <Chip className="factory-chip--attention" lead={<span className="factory-chip__dot" aria-hidden="true" />}>
      {t('parts.asks', { count })}
    </Chip>
  );
}

export interface UltracodeChipProps {
  harness: AgentHarness | null;
  on: boolean;
}

/* "Ultracode" in cyan. Only a Claude Code agent runs Ultracode, so any other
   harness shows no chip. */
export function UltracodeChip({ harness, on }: UltracodeChipProps) {
  const { t } = useTranslation('factoryInbox');
  if (!on || harness !== 'claude_code') return null;
  return <Chip className="factory-chip--ultracode">{t('fields.ultracode')}</Chip>;
}

export interface AccessChipProps {
  harness: AgentHarness | null;
  /* The agent's permission mode as its row carries it (InboxAgent.permission_mode). */
  mode: string | null;
}

/*
 * A shield and a Codex engine agent's permission mode, such as "Full access".
 * It follows pickLine in agents/agentsLabels.ts, which names the mode for
 * the Codex engine only: any other harness, Anton included, and a mode Code
 * doesn't name show no chip. Full access is focusable, and on hover or
 * keyboard focus its tip says what the mode lets the agent do. The tooltip
 * names no description, so the chip points at the same words in a hidden
 * span. A screen reader reads a hidden span that aria-describedby names, and
 * keeps it out of the chip's content, so it hears the tip once.
 */
export function AccessChip({ harness, mode }: AccessChipProps) {
  const { t } = useTranslation('factory');
  const tipId = useId();
  if (harness !== 'codex_engine' || !mode || !isPermissionMode(mode)) return null;
  const tip = mode === 'full_access' ? t('parts.access.fullAccessTip') : null;
  return (
    <Tooltip content={tip}>
      <Chip lead={<ChipIcon icon={Shield} />} className={tip ? 'factory-chip--tip' : undefined} tabIndex={tip ? 0 : undefined}
        aria-describedby={tip ? tipId : undefined}>
        {PERMISSION_LABELS[mode]}
        {tip && <span id={tipId} hidden>{tip}</span>}
      </Chip>
    </Tooltip>
  );
}
