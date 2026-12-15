import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { remindedWorkItemIds, waitsWithReminder } from '../../../../shared/factory-notifications';
import { askProjectionKey, isAgentQuestion, isPageQuestion, isWorkItemCard, type FactoryAsk } from '../asks/types';
import { canMoveWorkItem, canRemindWorkItem, compareAsks } from '../inbox/inboxModel';
import type { FactoryInbox, InboxLoad } from '../inbox/useFactoryInbox';
import type { WorkItem } from '../workItems';
import { captureSelection } from '../capture/captureSelection';
import { openCapture } from '../capture/captureStore';
import { acceptsFactoryShortcut, dialogOwnsFactoryKeys, FACTORY_NAV, isFactoryField, isVisibleKeyTarget } from './factoryKeys';
import { FactoryKeysSheet } from './FactoryKeysSheet';
import { useWorkItemActions, type WorkItemActions } from './workItemActions';

function focusAsk(scope: HTMLElement, ask: FactoryAsk, epoch: number, requireEpoch = false): boolean {
  const key = askProjectionKey(ask);
  /* The Inbox and the card store can observe a restore at different times.
     Opening sequences and ask IDs can both be reused in the new epoch. */
  const card = Array.from(scope.querySelectorAll<HTMLElement>('[data-factory-ask]')).find(element =>
    element.dataset.factoryAsk === ask.ask_id && element.dataset.factoryOpening === key &&
    element.dataset.factoryProject === ask.project_id &&
    ((!requireEpoch && element.dataset.factoryEpoch === undefined) || element.dataset.factoryEpoch === String(epoch)) &&
    element.dataset.factoryAskState === 'open' && isVisibleKeyTarget(element));
  if (!card) return false;
  card.focus();
  return document.activeElement === card;
}

type PageShortcut = (item: WorkItem, actions: WorkItemActions) => (() => void) | undefined;
const pageShortcuts = new Map<string, PageShortcut>([
  ['F2', ({ id }, actions) => actions.rename?.bind(actions, id)],
  ['p', ({ id }, actions) => actions.priority?.bind(actions, id)],
  ['d', ({ id }, actions) => actions.due?.bind(actions, id)],
  ['e', (item, actions) => item.item_type === 'todo'
    ? actions.markDone?.bind(actions, item.id) : canMoveWorkItem(item, 'done') ? actions.close?.bind(actions, [item.id]) : undefined],
  ['x', (item, actions) => canMoveWorkItem(item, 'drop') ? actions.drop?.bind(actions, [item.id]) : undefined],
  ['z', (item, actions) => canRemindWorkItem(item) ? actions.remind?.bind(actions, [item.id]) : undefined],
  ['s', (item, actions) => item.item_type === 'todo' ? actions.start?.bind(actions, item.id) : undefined],
]);

interface ViewShortcuts {
  inbox: Pick<FactoryInbox, 'view' | 'latest'> & { load: Pick<InboxLoad, 'snapshot'> };
  pageVisible?: boolean;
  navigationKey?: string;
  onOpenAsk?: (workItemId: string | null) => void;
}

/** Only the displayed Factory view or the hosted agent above it owns keys.
    The underlying Cowork and Code panels stay mounted when covered. */
export function FactoryKeysHost({ inbox, pageVisible = false, navigationKey, onOpenAsk }: ViewShortcuts) {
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
    const onTarget = inbox.view.kind === 'item' ? inbox.view.id === ask.work_item_id : ask.work_item_id === null;
    if (!pageVisible || !onTarget || !view || (request.visit && request.visit !== visit) || snapshot?.epoch !== epoch ||
        !snapshot.open_asks.some(current => current.state === 'open' && current.ask_id === ask.ask_id &&
          current.opened_seq === ask.opened_seq && current.project_id === ask.project_id &&
          current.work_item_id === ask.work_item_id && isWorkItemCard(current))) {
      pending.current = null;
      return;
    }
    request.visit = visit;
    const observer = new MutationObserver(tryFocus);
    function cleanUp() {
      observer.disconnect();
      document.removeEventListener('keydown', cancel, true);
      document.removeEventListener('pointerdown', cancel, true);
      document.removeEventListener('focusin', cancel, true);
    }
    function cancel() {
      if (pending.current === request) pending.current = null;
      cleanUp();
    }
    function tryFocus() {
      if (pending.current !== request || !view) return;
      if (dialogOwnsFactoryKeys(document.activeElement) || isFactoryField(document.activeElement)) { cancel(); return; }
      if (focusAsk(view, ask, epoch, true)) cancel();
    }
    tryFocus();
    if (!pending.current) return;
    /* A card may appear after its work item first renders. */
    observer.observe(document.body, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['data-factory-ask', 'data-factory-opening', 'data-factory-epoch', 'data-factory-ask-state'] });
    // The user may leave for a different control before the card stream answers.
    document.addEventListener('keydown', cancel, true);
    document.addEventListener('pointerdown', cancel, true);
    document.addEventListener('focusin', cancel, true);
    return cleanUp;
  }, [inbox, pageVisible, visit]);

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
        /* An ask on a work item reminded later waits with it, as the open-ask count leaves it out. */
        const reminded = remindedWorkItemIds(snapshot.work_items, Date.now());
        const oldest = snapshot.open_asks.filter(ask => ask.state === 'open' && !waitsWithReminder(ask, reminded)).sort(compareAsks)[0];
        if (!oldest) return;
        if (!focusAsk(root, oldest, snapshot.epoch)) {
          if (actions.openAsk) {
            actions.openAsk(oldest);
          } else if (onOpenAsk && isWorkItemCard(oldest) && (oldest.work_item_id
              ? inbox.latest.some(entry => entry.item.id === oldest.work_item_id && entry.item.project_id === oldest.project_id)
              : isPageQuestion(oldest) || (isAgentQuestion(oldest) && oldest.session_id))) {
            pending.current = { ask: oldest, epoch: snapshot.epoch };
            onOpenAsk(oldest.work_item_id);
          } else return;
        }
        event.preventDefault();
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
