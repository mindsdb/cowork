import { stateLabel } from './inboxLabels';
/*
 * The Inbox's groups in the side bar: the .env notice, the updates line, and
 * the four groups of open work items, each with its count and a fold. The
 * side bar's own Inbox row, above them, opens every work item in the main
 * area. The work item in view is marked, so the side bar shows where the
 * user is. Its agents and findings show on its page, not here, but for its
 * sessions: one that works is a line under its row, and one that asks has a
 * row of its own in Needs you, as a coordinator that asks or works has one
 * (SideBarAgentRow). While Factory
 * is signed out and Cowork's service answers (useFactorySignedOut), one line
 * with Sign in takes the place of the updates line, the load line and the
 * groups, and InboxReconnectingLine draws nothing.
 */
import { useWorkItemListKeys, type WorkItemListKeys } from './useWorkItemListKeys';
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { firstAgentFor } from '../../../../shared/factory-contract';
import { factoryNotifications } from '../../../platform/host';
import { useVisibleAsks } from './useBelowFoldAsks';
import { useTranslation } from '../../../lib/i18n';
import Menu from '../../components/ui/Menu';
import { useWorkItemActions } from '../keys/workItemActions';
import Button from '../../components/ui/Button';
import Ico from '../../components/Icons';
import { askAgentRow, askCardHeading, nodeText } from '../asks/askHeading';
import { stateLine } from '../agents/agentsLabels';
import { startFailed } from '../start/handoffStart';
import { EnvNotice, type IgnoredEnvLine } from './EnvNotice';
import { canMoveWorkItem, isDraftTodo, openingKind, sideBarGroups, SIDE_BAR_GROUPS, waitingAsks, type EntryStanding, type InboxEntry, type SideBarGroup } from './inboxModel';
import { sideBarTimePart, type Translate } from './inboxLabels';
import { InboxLoadLine } from './InboxLoadState';
import { useFactorySignedOut } from '../account/useFactoryAccount';
import { SignedOutInboxLine } from '../account/FactorySignIn';
import { ProgressLine } from './ProgressLine';
import { PartTime } from '../parts/PartTime';
import { StateDot, type DotState } from '../parts/StateDot';
import { useNow } from './useNow';
import { useHoldHandlers, type FactoryInbox } from './useFactoryInbox';
import { NewDot, NewLineText, useNewLineText } from './NewMark';
import { workWordKey } from './stageState';
import { addedByCoordinator, CoordinatorTimeMark } from './CoordinatorMark';
import { pauseOf, sideBarAgents, workingSessions } from './sideBarAgents';
import { agentChipKey } from './agentControl';
import { SessionLine, SideBarAgentRow, sideBarAgentStop } from './SideBarAgentRow';

/* A row's dot: amber while it waits on the user, cyan while an agent runs, dim while idle. A to-do has no agent, so no
   dot. A work item whose agent pauses or paused shows the pause mark in its place (pauseOf). */
const ROW_DOTS: Readonly<Record<EntryStanding, DotState | null>> = {
  needs_you: 'needs_you', in_progress: 'working', idle: 'idle', todos: null, done: 'done', dropped: null, combined: null,
};

const GROUP_KEYS: Record<SideBarGroup, string> = {
  needs_you: 'groups.needsYou', in_progress: 'groups.inProgress', idle: 'groups.idle', todos: 'groups.todos',
};

/* The line under a Needs you row's title: "Build didn't start" where its
   oldest ask's last start failed, else the first heading of its oldest
   ask's card (askCardHeading), read with the asking agent's row at its step
   on this work item, so Review's fix plan reads as one, else the Agents
   list's line for the prompt its longest-waiting agent at one answers in its
   terminal (InboxEntry.prompt), else "Part c failed" while a part of its
   split has failed, or "2 parts failed". A row whose agents wait only on
   asks that count toward other work items, or on a dialog Cowork can't name,
   gets none here, and Row says "Waiting in its terminal". A row in any other
   group has none of them, so it gets none either. */
function waitLine(entry: InboxEntry, now: number, factory: Translate, agents: Translate, inbox: Translate): ReactNode {
  const ask = waitingAsks(entry).at(0);
  if (ask) {
    const { start } = entry;
    if (start?.end && startFailed(start.end) && start.ask_id === ask.ask_id) {
      return factory('launch.refusals.title', { agent: factory('writers.' + start.agent, { ns: 'factoryLibrary' }) });
    }
    const agent = entry.agents.find(a => a.session_id === ask.session_id);
    return askCardHeading(ask, agent && askAgentRow(agent, entry), factory);
  }
  if (entry.prompt) return stateLine(agents, inbox, entry.prompt, now);
  const failed = entry.item.parts.filter(part => part.state === 'failed');
  return failed.length ? inbox('row.partFailed', { count: failed.length, label: failed[0].label }) : null;
}

/** The work item the active view belongs to, and the agent or page it shows. */
export interface SideBarSelection {
  workItemId?: string;
  agentId?: string;
  pageId?: string;
}

function Row({ entry, now, selection, tabOpen, onOpenItem, onMenu, menuOpen, keys }: {
  entry: InboxEntry; now: number; selection: SideBarSelection | null; tabOpen: boolean; onOpenItem: () => void;
  menuOpen: boolean; onMenu: (event: MouseEvent<HTMLButtonElement>) => void;
  keys?: WorkItemListKeys;
}) {
  const { t, i18n } = useTranslation('factoryInbox');
  const { t: factory } = useTranslation('factory');
  const { t: agentWords } = useTranslation('factoryAgents');
  const retained = entry.standing === 'in_progress' && (entry.item.state === 'done' || entry.item.state === 'dropped');
  const time = retained ? null : sideBarTimePart(t, entry, now, i18n.language);
  const line = waitLine(entry, now, factory, agentWords, t);
  /* A wait at a dialog in its terminal that Cowork can't name has no line of its own, so the row says where it waits. */
  const waitContent = entry.standing !== 'needs_you' ? null : line ?? (entry.asks.length ? null : t('row.inTerminal'));
  const wait = waitContent ? { content: waitContent, text: nodeText(waitContent) } : null;
  const id = entry.item.id;
  /* The row's own page shows: it is the current page. One of its agents or pages shows: it is the current work item. */
  const current = selection ? (selection.agentId || selection.pageId ? 'true' : 'page') : undefined;
  const pause = pauseOf(entry);
  const dot = pause ?? ROW_DOTS[entry.standing];
  /* A New row's line says what changed, in place of its bar and step. A start of its next agent is later than that
     change, so the row says how the start stands. */
  const changed = useNewLineText(entry);
  const newLine = entry.start ? null : changed;
  return <li data-work-item-id={id} data-needs-you-item={entry.standing === 'needs_you' ? id : undefined}
    tabIndex={keys ? -1 : undefined} onClickCapture={keys ? event => keys.onRowClick(event, id) : undefined}
    className="flex flex-col rounded-sm focus:outline-2 focus:outline-solid focus:outline-accent">
    <button type="button" className="nav-item factory-sidebar__item h-auto !py-1 min-w-0 flex-1 text-left"
      onClick={onOpenItem} onContextMenu={onMenu} aria-haspopup="menu" aria-expanded={menuOpen} data-open={menuOpen || undefined} aria-current={current}>
      {/* Two lines, 49px a row with its padding: the title, then the bar, what the row waits for (or its step when nothing waits) and the time. Each line has a set height, so every row matches, and each text cuts with … before the time leaves the row. */}
      <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
        <span className="flex h-5 min-w-0 items-center gap-2">
          {entry.newLine ? <NewDot /> : dot ? <StateDot state={dot} label={dot === 'needs_you' ? t(workWordKey('needs_you')) : undefined} /> : <span className="w-[7px] shrink-0" />}
          <span className="factory-sidebar__item-title min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{entry.item.title}</span>
          {tabOpen && <span className="factory-sidebar__open-tab" role="img" aria-label={t('sidebar.openTab')} />}
        </span>
        <span className="factory-sidebar__item-line flex h-[18px] min-w-0 items-center gap-2 pl-[15px] text-[11.5px] leading-[18px] text-ink-3">
          {newLine ? <NewLineText text={newLine} />
            : retained ? <span>{stateLabel(t, entry, now, i18n.language)}</span>
              /* A Draft to-do runs no agent yet, so its line names the one its Start starts. */
              : isDraftTodo(entry.item) ? <span className="factory-progress-label">{t('agents.' + firstAgentFor(openingKind(entry.item)))}</span>
                : <ProgressLine entry={entry} wait={wait} word={pause && t(agentChipKey(pause))} />}
          {time && <span className="ml-auto inline-flex shrink-0 items-center gap-[5px] whitespace-nowrap">
            {addedByCoordinator(entry.item) && <CoordinatorTimeMark />}
            {'kind' in time ? <PartTime kind={time.kind} value={time.value} title={time.title} /> : <span className="factory-time" title={time.title}>{time.words}</span>}
          </span>}
        </span>
      </span>
    </button>
    {workingSessions(entry).map(agent => <SessionLine key={agent.session_id} agent={agent} now={now} current={selection?.agentId === agent.session_id} />)}
  </li>;
}

interface InboxSidebarSectionProps {
  inbox: FactoryInbox;
  /* The Inbox is the main area's view. */
  active: boolean;
  visible?: boolean;
  envLines: IgnoredEnvLine[];
  keysActive?: boolean;
  notificationsUnavailable?: boolean;
  /* New work item's shortcut, once the page is on the build: the empty line then says how to open it. */
  startShortcut?: string;
  /* Where the active view is. Its work item is marked. */
  selection?: SideBarSelection;
  openWorkItemIds?: ReadonlySet<string>;
  /* Names a coordinator's project on its row. */
  projectName?: (id: string) => string | undefined;
}

const NO_PROJECT_NAME = () => undefined;

export function InboxSidebarSection(props: InboxSidebarSectionProps) {
  const keysActive = props.keysActive ?? props.active;
  return <InboxSidebarGroups key={props.inbox.load.snapshot?.epoch} {...props} keysActive={keysActive} />;
}

function InboxSidebarGroups({ inbox, active, visible = true, envLines, notificationsUnavailable, keysActive, startShortcut,
  selection, openWorkItemIds, projectName = NO_PROJECT_NAME }: InboxSidebarSectionProps) {
  const { t } = useTranslation('factoryInbox');
  const signedOut = useFactorySignedOut();
  const now = useNow();
  const lifecycle = useWorkItemActions();
  const [menu, setMenu] = useState<{ id: string; anchor: DOMRect } | null>(null);
  const hold = useHoldHandlers(inbox, 'sidebar');
  const [folded, setFolded] = useState<Set<SideBarGroup>>(() => new Set());
  const section = useRef<HTMLElement>(null);
  useVisibleAsks(section, inbox, visible && !signedOut && !folded.has('needs_you'));
  const target = inbox.view.notification;
  const needsYouTarget = target?.kind === 'inbox' && target.needsYou;
  /* A notification for Needs you unfolds that group. It follows the target
     during render, React's pattern for state that follows a prop. */
  const [unfoldedFor, setUnfoldedFor] = useState(target);
  if (unfoldedFor !== target) {
    setUnfoldedFor(target);
    if (needsYouTarget && folded.has('needs_you')) {
      const next = new Set(folded);
      next.delete('needs_you');
      setFolded(next);
    }
  }
  useEffect(() => {
    if (needsYouTarget) section.current?.querySelector('#factory-inbox-group-needs_you')?.scrollIntoView?.({ block: 'nearest' });
  }, [target, needsYouTarget]);
  const groups = sideBarGroups(inbox.entries);
  const agentRows = sideBarAgents(inbox.listSnapshot, inbox.entries);
  const agentRowsOf = (group: SideBarGroup) => agentRows.filter(row => row.group === group);
  const hasEntries = inbox.entries.length > 0 || agentRows.length > 0;
  const visibleEntries = signedOut ? [] : SIDE_BAR_GROUPS.flatMap(group => folded.has(group) ? [] : groups[group]);
  // The side bar moves and opens; a selection starts only in the Work items list.
  const stops = signedOut ? [] : SIDE_BAR_GROUPS.flatMap(group => folded.has(group) ? []
    : [...agentRowsOf(group).map(sideBarAgentStop), ...groups[group].map(entry => entry.item.id)]);
  const keys = useWorkItemListKeys(keysActive ? visibleEntries : [], inbox.showItem, { select: false, stops: keysActive ? stops : [] });
  const targetItem = menu && visibleEntries.find(entry => entry.item.id === menu.id)?.item;
  if (menu && (!targetItem || !visible)) setMenu(null);
  const canClose = targetItem && lifecycle.close && targetItem.item_type !== 'todo' && canMoveWorkItem(targetItem, 'done');
  const canDrop = targetItem && lifecycle.drop && canMoveWorkItem(targetItem, 'drop');
  const openItem = selection ? selection.workItemId ?? null : active && inbox.view.kind === 'item' ? inbox.view.id : null;
  // The Work items list draws its own stale bar, so the side bar leaves its bar out while the list shows.
  const showStale = !(active && inbox.view.kind === 'list');
  const fadeGroups = inbox.load.stale && showStale;
  function toggle(group: SideBarGroup) {
    setFolded(current => {
      const next = new Set(current);
      if (!next.delete(group)) next.add(group);
      return next;
    });
  }
  /* The rows' keys bubble to the wrapper, which only catches them. The section takes
     focus only from code; Tab goes to each row's own controls, and J or K works from any of them. */
  return <><div role="presentation" className="contents" data-work-item-list=""
    onFocusCapture={keysActive ? keys.onFocusCapture : undefined} onBlurCapture={keysActive ? keys.onBlurCapture : undefined}
    onMouseDownCapture={keysActive ? keys.rememberAnchor : undefined} onKeyDown={keysActive ? keys.onKeyDown : undefined}>
  <section ref={section} data-factory-inbox-sidebar="" data-work-item-list-focus={keysActive ? '' : undefined}
    tabIndex={keysActive ? -1 : undefined}
    aria-label={t('inbox')} className="flex flex-col gap-1.5" data-testid="factory-inbox-groups" {...hold}>
    {notificationsUnavailable && <div role="status" className="mx-1 mt-1 mb-2 flex flex-col items-start gap-1 rounded-[9px] border border-solid border-line-2 bg-surface-2 px-2.5 py-[9px] text-[12px] leading-[1.45] text-ink-2">
      <span>{t('notifications.unavailable', { ns: 'factory' })}</span>
      <Button variant="link" onClick={() => void factoryNotifications?.openSystemSettings()}>
        {t('notifications.systemSettings', { ns: 'factory' })}
      </Button>
    </div>}
    <EnvNotice lines={envLines} />
    {!signedOut && inbox.pendingUpdates > 0 && <Button data-work-item-updates="" size="sm" variant="subtle" onClick={inbox.applyUpdates}>
      {inbox.pendingUpdates === 1 ? t('updates.one') : t('updates.many', { count: inbox.pendingUpdates })}
    </Button>}
    {signedOut ? <SignedOutInboxLine />
      : <InboxLoadLine load={inbox.load} hasEntries={hasEntries} startShortcut={startShortcut} showStale={showStale} />}
    {/* An empty Inbox shows only its empty line, with no group headings. */}
    {!signedOut && inbox.load.snapshot && hasEntries && SIDE_BAR_GROUPS.map(group => {
      const rows = groups[group];
      const agents = agentRowsOf(group);
      const count = rows.length + agents.length;
      const open = !folded.has(group);
      const headingId = 'factory-inbox-group-' + group;
      const listId = headingId + '-rows';
      return <div key={group} className={`flex flex-col${fadeGroups ? ' opacity-[.55]' : ''}`}>
        {/* The heading's own type, not .section-label, which the side bar pads for headings outside
            a nav list. The count follows the name. */}
        <div className="flex items-center gap-1 pt-2 pb-1 pl-1">
          <button type="button" aria-expanded={open} aria-controls={open && count > 0 ? listId : undefined}
            onClick={() => toggle(group)}
            className="flex min-w-0 flex-1 items-center gap-1.5 border-0 bg-transparent p-0 text-left text-xs font-medium text-ink-3 cursor-pointer">
            <span aria-hidden className="inline-flex">{open ? Ico.chevDown(12) : Ico.chevRight(12)}</span>
            <span id={headingId}>{t(GROUP_KEYS[group])}</span>
            <span className="tabular-nums">{count}</span>
            {group === 'needs_you' && inbox.newAskCount > 0 && <span className="text-[11px] font-semibold text-accent-2 dark:text-cyan-300" aria-live="polite">
              {t('notifications.newAsks', { ns: 'factory', count: inbox.newAskCount })}
            </span>}
          </button>
        </div>
        {open && count > 0 && <ul id={listId} aria-labelledby={headingId} className="m-0 p-0 list-none flex flex-col gap-px">
          {agents.map(row => <SideBarAgentRow key={sideBarAgentStop(row)} row={row} now={now} inbox={inbox} projectName={projectName}
            current={Boolean(row.entry) && selection?.agentId === row.agent?.session_id} />)}
          {rows.map(entry => <Row key={entry.item.id} entry={entry} now={now} keys={keysActive ? keys : undefined}
            selection={openItem === entry.item.id ? selection ?? { workItemId: openItem } : null}
            menuOpen={menu?.id === entry.item.id} onMenu={event => {
              event.preventDefault();
              const anchor = event.clientX || event.clientY
                ? new DOMRect(event.clientX, event.clientY, 0, 0) : event.currentTarget.getBoundingClientRect();
              setMenu({ id: entry.item.id, anchor });
            }}
            tabOpen={openWorkItemIds?.has(entry.item.id) ?? false} onOpenItem={() => inbox.showItem(entry.item.id)} />)}
        </ul>}
      </div>;
    })}
  </section>
  </div>
    {menu && targetItem && visible && <Menu open anchor={menu.anchor} align="start" sideOffset={0} width={220}
      ariaLabel={targetItem.title} onClose={() => setMenu(null)} items={[
        { id: 'open', label: t('keys.open'), onClick: () => inbox.showItem(targetItem.id) },
        (canClose || canDrop) && { separator: true },
        canClose && {
          id: 'close', label: t('keys.close'), hint: 'E', disabled: !inbox.load.live,
          onClick: () => lifecycle.close?.([targetItem.id]),
        },
        canDrop && {
          id: 'drop', label: t('keys.drop'), hint: 'X', danger: true, disabled: !inbox.load.live,
          onClick: () => lifecycle.drop?.([targetItem.id]),
        },
      ]} />}
  </>;
}

/* W-Conn closes the rows with this line while Factory reconnects: a rule above it, 8px by 10px padding.
   The side bar draws it under its scrolling list (FactorySideBar's status), so it stays in view above the
   foot however long the list is. The 10px inset lines it up with the groups. */
export function InboxReconnectingLine({ stale }: { stale: boolean }) {
  const { t } = useTranslation('factory');
  const signedOut = useFactorySignedOut();
  if (signedOut || !stale) return null;
  return <p role="status" data-factory-inbox-reconnecting=""
    className="mx-2.5 mt-1 mb-0 flex shrink-0 items-center gap-2 border-0 border-t border-solid border-line px-2.5 py-2 text-[12px] text-ink-2">
    <span aria-hidden="true" className="h-[7px] w-[7px] shrink-0 rounded-full bg-ink-4" />
    {t('asks.reconnecting')}
  </p>;
}
