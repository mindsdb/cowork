import type { ComponentType, MouseEvent, ReactElement } from 'react';
import { Book, Compass, Folder, Inbox, Plug, Plus, SquareTerminal, type LucideProps } from 'lucide-react';

import { useTranslation } from '../../../lib/i18n';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import Kbd from '../../components/ui/Kbd';
import Tooltip from '../../components/ui/Tooltip';
import { badgeText } from '../../lib/badgeText';
import { shortcut, usesMacShortcuts } from '../../lib/shortcutLabel';
import { hasCount } from './counts';
import { hasView, type FactoryPage, type FactoryRow, type FactorySideBarProps } from './types';
import './factory-workspace.css';

export const FACTORY_ROW_GLYPHS: Record<FactoryRow, ComponentType<LucideProps>> = {
  inbox: Inbox,
  agents: SquareTerminal,
  library: Book,
  coordinator: Compass,
  projects: Folder,
  connectors: Plug,
};

export const START_WORK_GLYPH = Plus;

export const START_WORK_SHORTCUT = shortcut('N');

/** The New button's spoken name and tooltip: the page it opens, with its key. */
export function useStartWorkName(): string {
  const { t } = useTranslation('factory');
  return `${t('startBox.title')} (${START_WORK_SHORTCUT})`;
}

/** The New button's key as a screen reader says it. */
export function startWorkAriaShortcut(): string {
  return `${usesMacShortcuts() ? 'Meta' : 'Control'}+N`;
}

/** Each row's name. The Inbox and the Library keep their own views' titles, and Projects and Connectors read as in Cowork's side bar. */
export function useFactoryRowLabels(): Record<FactoryRow, string> {
  const { t } = useTranslation('factory');
  return {
    inbox: t('inbox', { ns: 'factoryInbox' }),
    agents: t('workspace.agents'),
    library: t('title', { ns: 'factoryLibrary' }),
    coordinator: t('workspace.coordinator'),
    projects: t('sidebar.nav.projects', { ns: 'shell' }),
    connectors: t('sidebar.nav.connectors', { ns: 'shell' }),
  };
}

/** A row's dot: amber (`--warning`) when something there needs the user,
    cyan (`--state-running`) when agents work and nothing needs the user. */
export type FactoryRowDot = 'warning' | 'running';

/** One side bar row as both the expanded side bar and the rail draw it. */
export interface FactoryRowItem {
  row: FactoryRow;
  label: string;
  /** The accessible name: the label, with the count when one shows. */
  name: string;
  glyph: ComponentType<LucideProps>;
  /** Absent: the row is not on this build, shows disabled and opens nothing. */
  onClick?: () => void;
  /** A view row that is open, as aria-current. */
  current: boolean;
  /** Shown only when there is something to count, and only in the expanded side bar. */
  count: number | null;
  countTone: 'warning' | 'muted';
  /** The rail shows this dot in place of a count. The expanded side bar shows it only on a row with no count. */
  dot: FactoryRowDot | null;
}

export function useFactoryRows({
  view,
  views,
  counts,
  onOpen,
  rowActive,
  onOpenCoordinator,
}: FactorySideBarProps): FactoryRowItem[] {
  const { t } = useTranslation('factory');
  const labels = useFactoryRowLabels();
  const asked = counts?.openAsks;
  const running = counts?.agents;
  const openAsks = hasCount(asked) ? asked : null;
  const agents = hasCount(running) ? running : null;
  const agentsDot: FactoryRowDot | null = hasCount(counts?.agentsWaiting) ? 'warning' : agents !== null ? 'running' : null;
  const page = (row: FactoryPage, count: number | null, name: string, dot: FactoryRowDot | null): FactoryRowItem => ({
    row,
    label: labels[row],
    name,
    glyph: FACTORY_ROW_GLYPHS[row],
    onClick: hasView(views, row) ? () => onOpen(row) : undefined,
    current: rowActive?.[row] ?? view === row,
    count,
    countTone: row === 'inbox' ? 'warning' : 'muted',
    dot,
  });
  return [
    page('inbox', openAsks, openAsks === null ? labels.inbox : t('workspace.inboxCount', { count: openAsks }), openAsks === null ? null : 'warning'),
    page('agents', agents, agents === null ? labels.agents : t('workspace.agentsCount', { count: agents }), agentsDot),
    page('library', null, labels.library, null),
    {
      row: 'coordinator',
      label: labels.coordinator,
      name: counts?.coordinatorWaiting ? t('coordinator.waitsOnYou') : labels.coordinator,
      dot: counts?.coordinatorWaiting ? 'warning' : null,
      glyph: FACTORY_ROW_GLYPHS.coordinator,
      onClick: onOpenCoordinator,
      current: rowActive?.coordinator ?? false,
      count: null,
      countTone: 'muted',
    },
    page('projects', null, labels.projects, null),
    page('connectors', null, labels.connectors, null),
  ];
}

/**
 * The attributes both forms put on a row's button. A row that is not on the
 * build stays focusable, so its tooltip can say why, and a click does nothing.
 */
export function rowButtonProps(item: FactoryRowItem) {
  const disabled = item.onClick === undefined;
  return {
    type: 'button' as const,
    onClick: disabled ? (event: MouseEvent) => event.preventDefault() : item.onClick,
    'aria-disabled': disabled || undefined,
    'aria-label': item.name,
    'aria-current': item.current ? ('page' as const) : undefined,
  };
}

/** A disabled row's tooltip says it is not on this build; a live row's needs none in the side bar. */
export function useRowTooltip(): (item: FactoryRowItem) => string | null {
  const { t } = useTranslation('factory');
  return (item) => (item.onClick === undefined ? t('workspace.rowNotOnBuild', { label: item.label }) : null);
}

function WithTooltip({ content, children }: { content: string | null; children: ReactElement }) {
  return content === null ? children : <Tooltip content={content} side="right">{children}</Tooltip>;
}

export function FactorySideBar(props: FactorySideBarProps) {
  const { t } = useTranslation('factory');
  const rows = useFactoryRows(props);
  const tooltip = useRowTooltip();
  const startName = useStartWorkName();
  const { onStartWork, groups, status } = props;
  return (
    <nav className="factory-sidebar" aria-label={t('workspace.label')} title={t('workspace.shortcuts', {
      inbox: shortcut('1'), agents: shortcut('2'), library: shortcut('3'), sidebar: shortcut('B'),
    })}>
      {/* New, the rows and the groups scroll together; the status line under them stays in view above the foot. */}
      <div className="factory-sidebar__scroll">
        {onStartWork && (
          <div className="anton-sidebar__cta-wrap">
            <Button
              variant="tinted"
              block
              size="lg"
              onClick={onStartWork}
              aria-label={startName}
              aria-keyshortcuts={startWorkAriaShortcut()}
              // .btn sets a 6px gap; the nav rows use 9px.
              style={{ gap: 9 }}
            >
              <Icon of={START_WORK_GLYPH} size={14} />
              <span className="flex-1 text-left font-medium">{t('workspace.new')}</span>
              <Kbd>{START_WORK_SHORTCUT}</Kbd>
            </Button>
          </div>
        )}
        <div className="nav-list px-2.5 flex flex-col gap-px">
          {rows.map((item) => (
            <WithTooltip key={item.row} content={tooltip(item)}>
              <button
                {...rowButtonProps(item)}
                className={`nav-item${item.current ? ' active' : ''}`}
              >
                <span className="nav-row__icon inline-flex shrink-0 items-center"><Icon of={item.glyph} size={16} /></span>
                <span className="nav-row__label flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{item.label}</span>
                {item.dot && item.count === null && <span aria-hidden="true" className={`factory-dot factory-dot--${item.dot} shrink-0`} />}
                {item.count !== null && (
                  <Badge variant={item.countTone} size="xs">{badgeText(item.count)}</Badge>
                )}
              </button>
            </WithTooltip>
          ))}
        </div>
        {groups && <div className="factory-sidebar__list">{groups}</div>}
      </div>
      {status}
    </nav>
  );
}

export default FactorySideBar;
