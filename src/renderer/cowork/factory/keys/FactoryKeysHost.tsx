import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isCoordinatorRequest, remindedWorkItemIds, waitsWithReminder } from '../../../../shared/factory-notifications';
import { waitsInQueue } from '../../../../shared/factory-queued-start';
import { focusAsk, focusAskOnceMounted } from '../asks/focusAsk';
import { isAgentQuestion, isPageQuestion, isWorkItemCard, type FactoryAsk } from '../asks/types';
import { canMoveWorkItem, canRemindWorkItem, compareAsks } from '../inbox/inboxModel';
import type { FactoryInbox, InboxLoad } from '../inbox/useFactoryInbox';
import type { WorkItemWithoutRepositories } from '../workItems';
import { captureSelection } from '../capture/captureSelection';
import { openCapture } from '../capture/captureStore';
import { acceptsFactoryShortcut, FACTORY_NAV } from './factoryKeys';
import { FactoryKeysSheet } from './FactoryKeysSheet';
import { useWorkItemActions, type WorkItemActions } from './workItemActions';

type PageShortcut = (item: WorkItemWithoutRepositories, actions: WorkItemActions) => (() => void) | undefined;
const pageShortcuts = new Map<string, PageShortcut>([
  ['F2', ({ id }, actions) => actions.rename?.bind(actions, id)],
  ['p', ({ id }, actions) => actions.priority?.bind(actions, id)],
  ['d', ({ id }, actions) => actions.due?.bind(actions, id)],
  ['e', (item, actions) => item.item_type === 'todo'
    ? actions.markDone?.bind(actions, item.id) : canMoveWorkItem(item, 'done') ? actions.close?.bind(actions, [item.id]) : undefined],
  ['x', (item, actions) => canMoveWorkItem(item, 'drop') ? actions.drop?.bind(actions, [item.id]) : undefined],
  ['z', (item, actions) => canRemindWorkItem(item) ? actions.remind?.bind(actions, [item.id]) : undefined],
]);

interface ViewShortcuts {
  inbox: Pick<FactoryInbox, 'view' | 'latest'> & { load: Pick<InboxLoad, 'snapshot'> };
  pageVisible?: boolean;
  /* A coordinator's page shows, whose Chat answers the asks with no work item. */
  coordinatorVisible?: boolean;
  navigationKey?: string;
  /* Opens the ask where it is answered: its work item's page, or for a
     coordinator's request, its coordinator's Chat (useFactoryWindow). */
  onOpenAsk?: (ask: FactoryAsk) => void;
}

/** Only the displayed Factory view or the hosted agent above it owns keys.
    The underlying Cowork and Code panels stay mounted when covered. */
export function FactoryKeysHost({ inbox, pageVisible = false, coordinatorVisible = false, navigationKey, onOpenAsk }: ViewShortcuts) {
  const visit = useMemo(() => ({ navigationKey }), [navigationKey]);
  const [sheetVisit, setSheetVisit] = useState<typeof visit | null>(null);
  const actions = useWorkItemActions();
  const pending = useRef<{ ask: FactoryAsk; epoch: number; visit?: typeof visit } | null>(null);

  /* Only an explicit A may move focus when navigation mounts the matching card. */
  useLayoutEffect(() => {
    const request = pending.current;
    if (!request) return;
    const { ask, epoch } = request;
    const snapshot = inbox.load.snapshot;
    const view = document.querySelector<HTMLElement>('[data-factory-key-view]');
    const onTarget = ask.work_item_id === null ? coordinatorVisible
      : pageVisible && inbox.view.kind === 'item' && inbox.view.id === ask.work_item_id;
    if (!onTarget || !view || (request.visit && request.visit !== visit) || snapshot?.epoch !== epoch ||
        !snapshot.open_asks.some(current => current.state === 'open' && current.ask_id === ask.ask_id &&
          current.opened_seq === ask.opened_seq && current.project_id === ask.project_id &&
          current.work_item_id === ask.work_item_id && (isWorkItemCard(current) || isCoordinatorRequest(current, snapshot.sessions)))) {
      pending.current = null;
      return;
    }
    request.visit = visit;
    /* A card may appear after its work item first renders, and the user may
       leave for a different control before the card stream answers. */
    return focusAskOnceMounted(() => pending.current === request && focusAsk(view, ask, epoch, true), () => {
      if (pending.current === request) pending.current = null;
    });
  }, [inbox, pageVisible, coordinatorVisible, visit]);

  useEffect(() => {
    function handle(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      /* ⇧C captures the selected text; Shift leaves every other letter alone. */
      if (event.shiftKey && key !== '?' && key !== 'c') return;
      const globalKey = key === '?' || key === 'a' || key === 'c';
      const pageShortcut = pageVisible && inbox.view.kind === 'item' ? pageShortcuts.get(key) : undefined;
      if (!globalKey && !pageShortcut) return;
      if (!acceptsFactoryShortcut(event)) return;
      const view = document.querySelector<HTMLElement>('[data-factory-key-view]');
      const root = view;
      if (!root) return;
      const source = event.composedPath()[0];
      const target = source instanceof Element ? source : document.activeElement;
      const inPage = target === document.body || target === document.documentElement || (!!target && root.contains(target));
      const inFactoryNav = globalKey && target?.closest(FACTORY_NAV);
      if (!inPage && !inFactoryNav) return;
      if (key === '?') {
        event.preventDefault();
        setSheetVisit(visit);
      } else if (key === 'c') {
        /* C opens Capture, empty or on what it kept; ⇧C quotes the
           selection, and with none opens as C does. */
        event.preventDefault();
        const selected = event.shiftKey ? captureSelection() : null;
        openCapture(selected ?? undefined);
      } else if (key === 'a') {
        const snapshot = inbox.load.snapshot;
        if (!snapshot) return;
        /* An ask on a work item reminded later waits with it, one whose queued Start waits by itself asks
           nothing yet, and no agent waits on a cut-off request, as the open-ask count leaves all three out. */
        const reminded = remindedWorkItemIds(snapshot.work_items, Date.now());
        const waiting = snapshot.open_asks.filter(ask => ask.state === 'open' && ask.kind !== 'kept_ask' && !waitsInQueue(ask)
          && !waitsWithReminder(ask, reminded)).sort(compareAsks);
        /* Where an ask is answered off the view: its work item's page, or a
           coordinator's request on its Chat. */
        const opens = (ask: FactoryAsk) => isCoordinatorRequest(ask, snapshot.sessions) || (isWorkItemCard(ask) && (ask.work_item_id
          ? inbox.latest.some(entry => entry.item.id === ask.work_item_id && entry.item.project_id === ask.project_id)
          : isPageQuestion(ask) || (isAgentQuestion(ask) && Boolean(ask.session_id))));
        /* The oldest ask A can reach: its card or row takes the focus where
           the view shows it, as the Inbox's list shows each coordinator
           request, else A opens it where it is answered. An older ask that
           neither shows nor opens, as a Replace whose note is being written,
           doesn't hold A back. */
        for (const ask of waiting) {
          if (focusAsk(root, ask, snapshot.epoch)) {
            event.preventDefault();
            return;
          }
          if (actions.openAsk) {
            actions.openAsk(ask);
          } else if (onOpenAsk && opens(ask)) {
            pending.current = { ask, epoch: snapshot.epoch };
            onOpenAsk(ask);
          } else continue;
          event.preventDefault();
          return;
        }
      } else if (pageShortcut && inPage && inbox.view.kind === 'item') {
        const { id } = inbox.view;
        const item = inbox.latest.find(entry => entry.item.id === id)?.item;
        const run = item && pageShortcut(item, actions);
        if (run) {
          event.preventDefault();
          run();
        }
      }
    }
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, [inbox, pageVisible, actions, onOpenAsk, visit]);

  return sheetVisit === visit ? <FactoryKeysSheet open onClose={() => setSheetVisit(null)} /> : null;
}
