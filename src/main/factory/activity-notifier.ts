import { LAUNCH_FAILED_REASONS } from '../../shared/factory-contract';
import {
  isNotificationRecord, type NotificationSession, type FactoryNotificationEvent, type FactoryNotificationSnapshot,
  type FactoryNotificationTarget, type NotificationWorkItem,
} from '../../shared/factory-notifications';
import { shortText } from '../../shared/factory-one-line';
import { sessionNumber } from '../../shared/factory-worktree';
import type { FactoryBanner } from './ask-notifier';

type Kind = 'asks' | 'failures' | 'parts' | 'notes';
type ReadBefore = (visit: (event: FactoryNotificationEvent) => void) => Promise<void>;
interface ActivityOptions {
  enabled(kind: Kind): boolean;
  isFocused?(): boolean;
  post(banner: FactoryBanner, target: FactoryNotificationTarget): void;
  translate(key: string, values?: Record<string, string | number>): string;
  projectName?(id: string): string | undefined;
}

type ThreadTarget = Extract<FactoryNotificationTarget, { kind: 'library-thread' }>;

/** A tray send the sidecar moved to Answered: a reply or a saved version in
   its reading turn. A turn that does both sends this event once for each. */
export function answeredSend(event: FactoryNotificationEvent): { pageId: string; sendId: string } | undefined {
  const { state, page_id: pageId, send_id: sendId } = event.data;
  if (event.kind === 'tray_send.changed' && state === 'answered' && typeof pageId === 'string' && pageId
    && typeof sendId === 'string' && sendId) return { pageId, sendId };
}

/** The closing note of a flow's last agent: the summary of a final hand-off's
   opening. The sidecar closes that ask in the write that opens it, so it never
   waits in Needs you and the ask notifier, which announces open asks only,
   never shows it (finish_final_handoff in cowork-server's
   cowork/factory/handoffs.py). Undefined for any other event. */
export function closingNote(event: FactoryNotificationEvent): string | undefined {
  const { kind, handoff, summary } = event.data;
  if (event.kind !== 'ask.opened' || kind !== 'next_agent' || !isNotificationRecord(handoff) || handoff.kind !== 'final') return;
  return typeof summary === 'string' ? summary : '';
}

function prKey(itemId: string, repo: string, number: number): string {
  return JSON.stringify([itemId, repo.toLowerCase(), number]);
}

function ciChange(event: FactoryNotificationEvent) {
  const { repo, number, state, ci } = event.data;
  if (!event.work_item_id || typeof repo !== 'string' || !repo
    || typeof number !== 'number' || !Number.isSafeInteger(number) || number <= 0) return;
  /* The worker can publish pr.state with the new result just before ci.state.
     Only the explicit reset to an empty check suite comes from pr.state. */
  const result = event.kind === 'pr.state' && ci === 'none' ? 'none' : event.kind === 'ci.state' ? state : undefined;
  if (result !== 'pending' && result !== 'passing' && result !== 'failing' && result !== 'none') return;
  return { key: prKey(event.work_item_id, repo, number), state: result, repo, number };
}

type Failure = 'failed' | 'interrupted';

function legacyFailureKind(event: FactoryNotificationEvent): Failure | undefined {
  if (event.kind === 'failed' || event.kind === 'interrupted') return event.kind;
  if (event.kind === 'limit.reached') return 'failed';
  const reason = event.data.reason;
  if (event.kind === 'turn.ended' && (reason === 'failed' || reason === 'interrupted')) return reason;
  if (event.kind === 'session.ended' && LAUNCH_FAILED_REASONS.some(value => value === reason)) return 'failed';
}

export function isActivityFailureCandidate(event: FactoryNotificationEvent): boolean {
  const transition = event.data.session_state_transition;
  if (transition !== undefined) return transition === 'failed' || transition === 'interrupted';
  return legacyFailureKind(event) !== undefined;
}

function failureAt(event: FactoryNotificationEvent, session: NotificationSession): Failure | undefined {
  const transition = event.data.session_state_transition;
  if (transition !== undefined) return transition === 'failed' || transition === 'interrupted' ? transition : undefined;
  // Historical rows predate the reducer's explicit decision. Its state_since
  // stays at the original receipt even when later receipts repeat the state.
  const legacy = legacyFailureKind(event);
  if (!legacy || legacy !== session.state || !event.at || !session.state_since) return;
  if (event.at === session.state_since) return legacy;
  // SQLite emits UTC; an older projected state can preserve the producer's
  // offset. Date.parse alone would collapse distinct microsecond receipts.
  const submillis = (date: string) => (date.match(/\.(\d+)/)?.[1] ?? '').padEnd(6, '0').slice(3);
  if (Date.parse(event.at) === Date.parse(session.state_since) && submillis(event.at) === submillis(session.state_since)) return legacy;
}

export function refreshForActivity(event: FactoryNotificationEvent, snapshot: FactoryNotificationSnapshot): boolean {
  if (event.kind === 'work_item.changed' && 'title' in event.data) return true;
  if (event.data.session_state_transition === undefined && legacyFailureKind(event)) return true;
  const usesContext = isActivityFailureCandidate(event) || event.kind === 'ci.state' || event.kind === 'tray_send.changed'
    || (event.kind === 'waiting.user' && event.data.marked_new === true) || event.kind === 'part.state';
  if (!usesContext) return false;
  const session = snapshot.sessions.find(row => row.session_id === event.session_id);
  const itemId = event.work_item_id ?? session?.work_item_id;
  const item = snapshot.work_items.find(row => row.id === itemId);
  return (!!itemId && !item) || (!!event.session_id && !session)
    || (event.kind === 'part.state' && !item?.parts?.some(part => part.label === event.data.label));
}

function isCompleted(state: string | undefined): boolean {
  return state === 'done' || state === 'merged';
}

class PartProgress {
  readonly states = new Map<string, string>();
  done = 0;
  roster: 'unseen' | 'complete' | 'partial' = 'unseen';

  set(label: string, state: string): string | undefined {
    const old = this.states.get(label);
    if (old === undefined && this.roster === 'complete') this.roster = 'partial';
    this.states.set(label, state);
    this.done += Number(isCompleted(state)) - Number(isCompleted(old));
    return old;
  }

  // Part state moves arrive as part.state. The roster supplies the initial
  // state for newly introduced labels, including already-completed imports.
  addRoster(parts: { label: string; state: string }[]): void {
    for (const part of parts) {
      if (!this.states.has(part.label)) this.set(part.label, part.state);
    }
    this.roster = parts.length ? 'complete' : 'unseen';
  }

  counts(item: NotificationWorkItem, exact: boolean): { done: number; total: number } | undefined {
    // A producer may emit only part.state. Use the snapshot's label count
    // for that roster, but never borrow completion states from its future.
    const total = this.roster === 'complete' ? this.states.size : item.parts?.length;
    if (!total || total < this.done) return;
    if (this.roster === 'partial' && this.states.size !== total) {
      // A bounded or conflicting roster omitted a change. Only an exact
      // snapshot can fill its missing states.
      if (!exact || !item.parts) return;
      return { done: item.parts.filter(row => isCompleted(row.state)).length, total };
    }
    return { done: this.done, total };
  }
}

function progressFor(parts: Map<string, PartProgress>, itemId: string): PartProgress {
  let progress = parts.get(itemId);
  if (!progress) {
    progress = new PartProgress();
    parts.set(itemId, progress);
  }
  return progress;
}

function recordRoster(parts: Map<string, PartProgress>, event: FactoryNotificationEvent): void {
  if (!event.work_item_id || (event.kind !== 'work_item.created' && event.kind !== 'work_item.changed')) return;
  if (event.partial_fields?.includes('parts')) {
    progressFor(parts, event.work_item_id).roster = 'partial';
    return;
  }
  const field = event.data.parts;
  const roster = event.kind === 'work_item.created' ? field : isNotificationRecord(field) ? field.new : undefined;
  if (Array.isArray(roster) && roster.every((p): p is { label: string; state: string } =>
    isNotificationRecord(p) && typeof p.label === 'string' && typeof p.state === 'string')) {
    progressFor(parts, event.work_item_id).addRoster(roster);
  }
}

function partChange(event: FactoryNotificationEvent) {
  const { label, state } = event.data;
  if (event.kind === 'part.state' && typeof label === 'string' && label && typeof state === 'string') return { label, state };
}

function recordWait(waits: Set<string>, event: FactoryNotificationEvent): boolean {
  const sessionId = event.session_id;
  if (!sessionId) return false;
  if (event.kind === 'waiting.user' && event.data.marked_new === true) {
    const first = !waits.has(sessionId);
    waits.add(sessionId);
    return first;
  }
  if (['turn.started', 'waiting.cleared', 'session.launching', 'session.ended'].includes(event.kind)
    || event.data.session_state_transition === 'failed' || event.data.session_state_transition === 'interrupted'
    || (event.data.session_state_transition === undefined && (event.kind === 'failed' || event.kind === 'interrupted'))) {
    waits.delete(sessionId);
  }
  return false;
}

/* An agent's name as the Agents list shows it (agentsLabels.ts agentTitle):
   its kind's name, such as Build, else its handle for a kind this build
   doesn't name. */
export function agentTitle(translate: ActivityOptions['translate'], session: { name: string; flow_agent?: string }): string {
  if (!session.flow_agent) return session.name;
  const number = session.flow_agent === 'sub_session' ? sessionNumber({ name: session.name }) : null;
  if (number !== null) return translate('factoryInbox:agents.sub_session_numbered', { number });
  const key = 'agents.' + session.flow_agent;
  const title = translate('factoryInbox:' + key);
  return title === key || title === 'factoryInbox:' + key ? session.name : title;
}

export class FactoryActivityNotifier {
  private snapshot?: FactoryNotificationSnapshot;
  private waits = new Set<string>();
  private readonly answered = new Set<string>();
  private parts = new Map<string, PartProgress>();
  private ci = new Map<string, string>();
  private progressKnown = false;
  private historyKnown = false;
  private lastSeq = 0;
  private generation = 0;

  constructor(private readonly options: ActivityOptions) {}

  reset(): void {
    this.generation++;
    this.snapshot = undefined;
    this.waits.clear();
    this.answered.clear();
    this.parts.clear();
    this.ci.clear();
    this.progressKnown = false;
    this.historyKnown = false;
    this.lastSeq = 0;
  }

  onSnapshot(snapshot: FactoryNotificationSnapshot, after: number): void {
    if (this.snapshot && this.snapshot.epoch !== snapshot.epoch) this.reset();
    if (this.snapshot && this.snapshot.as_of_seq > snapshot.as_of_seq) return;
    if (!this.snapshot && after === 0) this.historyKnown = this.progressKnown = true;
    this.snapshot = snapshot;
    // A later projection may include work that has yet to ring.
    if (snapshot.as_of_seq !== after) return;
    this.progressKnown = true;
    this.ci.clear();
    this.parts.clear();
    for (const item of snapshot.work_items) {
      for (const pr of item.prs ?? []) this.ci.set(prKey(item.id, pr.repo, pr.number), pr.ci);
      if (item.parts) progressFor(this.parts, item.id).addRoster(item.parts);
    }
  }

  private async restoreHistory(readBefore: ReadBefore): Promise<void> {
    const generation = this.generation;
    const ci = new Map<string, string>();
    const parts = new Map<string, PartProgress>();
    const waits = new Set<string>();
    const sessionItems = new Map(this.snapshot?.sessions.map(row => [row.session_id, row.work_item_id]));
    await readBefore(earlier => {
      recordWait(waits, earlier);
      if (this.progressKnown) return;
      const change = ciChange(earlier);
      if (change) ci.set(change.key, change.state);
      recordRoster(parts, earlier);
      const part = partChange(earlier);
      if (part) {
        const itemId = earlier.work_item_id ?? (earlier.session_id && sessionItems.get(earlier.session_id));
        if (itemId) progressFor(parts, itemId).set(part.label, part.state);
      }
    });
    if (generation !== this.generation) return;
    this.waits = waits;
    this.historyKnown = true;
    if (!this.progressKnown) {
      this.ci = ci;
      this.parts = parts;
      this.progressKnown = true;
    }
  }

  async onEvent(event: FactoryNotificationEvent, readBefore: ReadBefore): Promise<void> {
    const snapshot = this.snapshot;
    if (!snapshot || event.seq <= this.lastSeq) return;
    const generation = this.generation;
    const session = snapshot.sessions.find(row => row.session_id === event.session_id);
    const itemId = event.work_item_id ?? session?.work_item_id;
    const item = snapshot.work_items.find(row => row.id === itemId);
    const agent = session && agentTitle(this.options.translate, session);
    const t = this.options.translate;
    const change = ciChange(event);
    const part = partChange(event);
    const markedWait = event.kind === 'waiting.user' && event.data.marked_new === true;
    const answered = answeredSend(event);
    const closing = closingNote(event);
    // One ordered history read restores every classifier that needs a durable
    // baseline. A muted or focused receipt still updates its local state.
    if (!this.historyKnown && item && !this.options.isFocused?.() && (
      (markedWait && this.options.enabled('asks'))
      || (!this.progressKnown && (
        (change?.state === 'failing' && !this.ci.has(change.key) && this.options.enabled('failures'))
        || (part?.state === 'done' && this.options.enabled('parts'))
        || (part?.state === 'failed' && this.options.enabled('failures'))
      ))
    )) {
      await this.restoreHistory(readBefore);
      if (generation !== this.generation) return;
    }

    const firstWait = recordWait(this.waits, event);
    recordRoster(this.parts, event);
    const failure = session && failureAt(event, session);
    if (change && item) {
      const previous = this.ci.get(change.key);
      this.ci.set(change.key, change.state);
      if (change.state === 'failing' && previous !== 'failing') {
        const name = change.repo.split('/').at(-1) || change.repo;
        this.workItemBanner('failures', item, t('notifications.banner.ciFailed', { repo: name, number: change.number }));
      }
    } else if (part && item) {
      const progress = progressFor(this.parts, item.id);
      const previous = progress.set(part.label, part.state);
      if (part.state === 'failed' && previous !== 'failed') {
        this.workItemBanner('failures', item, t('notifications.banner.partFailed', { label: part.label }));
      } else if (part.state === 'done' && previous !== 'done') {
        const counts = progress.counts(item, snapshot.as_of_seq === event.seq);
        if (counts) this.workItemBanner('parts', item, t('notifications.banner.partsDone', counts));
      }
    } else if (failure && agent) {
      const body = t(failure === 'failed' ? 'notifications.banner.agentFailed' : 'notifications.banner.agentInterrupted', { agent });
      if (item) this.workItemBanner('failures', item, body);
      else if (session.flow_agent === 'coordinator' && this.options.enabled('failures')) {
        const title = t('notifications.banner.coordinator', { project: this.options.projectName?.(event.project_id) ?? event.project_id });
        this.options.post({ title, body }, { kind: 'coordinator', projectId: event.project_id, sessionId: session.session_id });
      }
    } else if (closing !== undefined && item && agent) {
      /* A finished flow tells the person once, with its note, as its open
         card's banner did before the note stopped waiting on them. */
      this.workItemBanner('asks', item, closing.trim()
        ? t('notifications.banner.summary', { agent, summary: shortText(closing) })
        : t('factoryInbox:newLine.ask.next_agent_final', { agent }));
    } else if (firstWait && item && agent) {
      this.workItemBanner('asks', item, t('notifications.banner.waiting', { agent }));
    } else if (answered && agent) {
      /* The work item's title, or for the coordinator's own page its project. */
      const title = item?.title ?? (session?.flow_agent === 'coordinator'
        ? t('notifications.banner.coordinator', { project: this.options.projectName?.(event.project_id) ?? event.project_id }) : undefined);
      if (title) this.answeredNotes(title, agent, { kind: 'library-thread', ...answered, storeEpoch: snapshot.epoch });
    }
    this.lastSeq = event.seq;
  }

  /* One banner per send: an Answered send never moves again, so a later
     event for it, such as the reply after a saved version, posts nothing. A
     send that was quiet by preference or focus is still consumed once. */
  private answeredNotes(title: string, agent: string, target: ThreadTarget): void {
    if (this.answered.has(target.sendId)) return;
    this.answered.add(target.sendId);
    if (this.options.enabled('notes')) {
      this.options.post({ title, body: this.options.translate('notifications.banner.answeredNotes', { agent }) }, target);
    }
  }

  private workItemBanner(kind: Kind, item: NotificationWorkItem, body: string): void {
    if (this.options.enabled(kind)) this.options.post({ title: item.title, body }, { kind: 'work-item', workItemId: item.id, changeLine: body });
  }
}
