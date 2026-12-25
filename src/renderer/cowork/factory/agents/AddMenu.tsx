/*
 * The "+" at the right end of an open work item's bar, and its menu of two
 * entries (addEntries): "Start Review", off with what it waits for, such as
 * "After Build's sign-off", until the work item's page would offer it, and
 * "Run Build again", "Replaces Build's row". The menu reads the work item's
 * history when it opens, to tell whether the next step can start.
 *
 * Each entry posts the next-agent route, as the work item page's Start does,
 * and opens the work item's page at the Start ask the route answers with,
 * where the user presses Start with the agent's picks and checks. "Run Build
 * again" ends Build first while it hasn't ended, through End agent's confirm,
 * whose close check says what the end closes; Cancel ends nothing and posts
 * nothing, and a failed end posts nothing. One call runs at a time. A refusal
 * says why in the words the work item page uses (startRefusalLine), and the
 * list shows it above the groups.
 *
 * The calls and the confirm belong to the list (useAgentStarts), not to the
 * bar: the end can take the work item's last open agent out of the Open
 * view, and with it the bar and its "+", while the call still runs.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { OverflowMenu } from '../../components/OverflowMenu';
import { Icon } from '../../components/ui/Icon';
import type { MenuItem } from '../../components/ui/Menu';
import type { InboxEntry } from '../inbox/inboxModel';
import { readWorkItemEvents } from '../inbox/useWorkItemHistory';
import { flowAgentTitle, startRefusalLine } from '../inbox/WorkItemControls';
import { startNextAgent } from '../inbox/workItemStart';
import { addEntries, type AddEntry, type AddHistory, type NextWait } from './addMenuModel';
import { agentTitle } from './agentsLabels';
import { EndAgentConfirm } from './EndAgentConfirm';

/* What a "+" call left to say: its words, and Try again where a later try
   can fix it, as after a lost connection. */
export interface AddNotice {
  text: string;
  retry: (() => void) | null;
}

type RunAgain = Extract<AddEntry, { kind: 'again' }>;

/* An off next step's hint, by what it waits for: "After Build’s sign-off",
   "After the Linear ticket" while Plan's ticket is due, "After Build’s
   hand-off" once Build is signed off, "Starting…" while a Start the user
   gave waits for its launch, or "Couldn’t check" after the history read
   failed. */
const OFF_HINTS: Readonly<Record<NextWait, string>> = {
  sign_off: 'add.after',
  ticket: 'add.afterTicket',
  handoff: 'add.afterHandoff',
  start: 'add.starting',
  check: 'add.checkFailed',
};

export interface AgentStarts {
  /* A call runs: every "+" turns off until it answers. */
  busy: boolean;
  notice: AddNotice | null;
  dismiss: () => void;
  /* What a menu entry does on a click: posts its route, or opens End
     agent's confirm first for a run again of an agent that hasn't ended. */
  choose: (workItemId: string, chosen: AddEntry) => void;
  /* End agent's confirm while it shows. */
  confirm: ReactNode;
}

/**
 * The "+" menus' calls, kept on the list. `live` is the Inbox's stream: the
 * route answers only while it is open. `onOpenAsk` opens the work item's
 * page with the Start ask in view.
 */
export function useAgentStarts(live: boolean, onOpenAsk: ((workItemId: string, askId: string) => void) | undefined): AgentStarts {
  const { t } = useTranslation('factoryAgents');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<AddNotice | null>(null);
  const [ending, setEnding] = useState<{ workItemId: string; chosen: RunAgain; ends: NonNullable<RunAgain['ends']> } | null>(null);
  const running = useRef(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function start(workItemId: string, chosen: AddEntry) {
    if (running.current) return;
    running.current = true;
    const call = new AbortController();
    controller.current = call;
    setBusy(true);
    setNotice(null);
    const agent = flowAgentTitle(t, chosen.agent);
    const failed: AddNotice = { text: t('workItemPage.start.failed', { ns: 'factoryInbox', agent }),
      retry: () => { void start(workItemId, chosen); } };
    try {
      const outcome = await startNextAgent(workItemId, chosen.agent, live, call.signal);
      if (call.signal.aborted) return;
      if (outcome.kind === 'ask' || outcome.kind === 'ask_open') onOpenAsk?.(workItemId, outcome.ask_id);
      else if (outcome.kind === 'reconnecting') setNotice({ ...failed, text: t('add.reconnecting', { agent }) });
      else setNotice({ retry: null, text: startRefusalLine(t, outcome.code, chosen.kind === 'again', chosen.agent, chosen.current) });
    } catch {
      if (!call.signal.aborted) setNotice(failed);
    } finally {
      running.current = false;
      if (!call.signal.aborted) setBusy(false);
    }
  }

  function choose(workItemId: string, chosen: AddEntry) {
    if (running.current) return;
    if (chosen.kind === 'again' && chosen.ends) setEnding({ workItemId, chosen, ends: chosen.ends });
    else void start(workItemId, chosen);
  }

  const confirm = ending && <EndAgentConfirm key={ending.ends.session_id} sessionId={ending.ends.session_id}
    name={agentTitle(t, ending.ends)} handle={ending.ends.name} runAgain
    onClose={() => setEnding(null)} onEnded={() => { void start(ending.workItemId, ending.chosen); }} />;
  return { busy, notice, dismiss: () => setNotice(null), choose, confirm };
}

export interface AddMenuProps {
  entry: InboxEntry;
  /* The work item's title as its bar shows it. */
  title: string;
  /* The snapshot's store epoch, which the history read names. */
  epoch: number | undefined;
  starts: Pick<AgentStarts, 'busy' | 'choose'>;
}

export function AddMenu({ entry, title, epoch, starts }: AddMenuProps) {
  const { t } = useTranslation('factoryAgents');
  const workItemId = entry.item.id;
  const [history, setHistory] = useState<AddHistory>('loading');
  const [reading, setReading] = useState(0);
  const [open, setOpen] = useState(false);

  /* Reads the history each time the menu opens, so a sign-off since the
     last open counts. */
  useEffect(() => {
    if (reading === 0 || epoch === undefined) return undefined;
    const read = new AbortController();
    readWorkItemEvents(workItemId, epoch, 0, read.signal).then(page => {
      if (!read.signal.aborted) setHistory(page ? page.items : 'failed');
    }, () => {
      if (!read.signal.aborted) setHistory('failed');
    });
    return () => read.abort();
  }, [reading, workItemId, epoch]);

  const items: MenuItem[] = addEntries(entry, history).map(item => {
    const agent = flowAgentTitle(t, item.agent);
    if (item.kind === 'next') {
      return { id: 'next', label: t('add.next', { agent }), disabled: starts.busy || item.state !== 'on',
        hint: item.waits ? t(OFF_HINTS[item.waits], { agent: agentTitle(t, item.current) })
          : item.state === 'checking' ? t('add.checking') : undefined,
        onClick: () => starts.choose(workItemId, item) };
    }
    return { id: 'again', label: t('add.again', { agent }), disabled: starts.busy, hint: t('add.replaces', { agent }),
      onClick: () => starts.choose(workItemId, item) };
  });

  return <OverflowMenu items={items} width={300} icon={<Icon of={Plus} size={14} />} label={t('add.label', { title })}
    title={t('add.title')} disabled={starts.busy} triggerClassName="factory-agents__add" open={open}
    onOpenChange={next => {
      setOpen(next);
      if (!next) return;
      setHistory('loading');
      setReading(count => count + 1);
    }} />;
}
