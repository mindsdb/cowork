import { FLOW_AGENTS, WORK_KINDS, isOneOf, proposesFirstAgent } from '../../shared/factory-contract';
import {
  countOpenFactoryAsks, countsAsOpenFactoryAsk, isNotificationRecord, isRemindedLater, remindedWorkItemIds,
  type FactoryNotificationEvent, type FactoryNotificationSnapshot, type FactoryNotificationTarget,
  type NotificationAsk,
} from '../../shared/factory-notifications';
import { shortWorkItemId } from '../../shared/factory-worktree';

export interface FactoryBanner {
  title: string;
  body: string;
}

export interface FactoryBannerCallbacks {
  click(): void;
  failed(): void;
  shown(): void;
}

export interface FactoryAskNotifierOptions {
  isFocused(): boolean;
  asksEnabled(): boolean;
  badgeEnabled(): boolean;
  setBadge(count: number): void;
  onFailed(): void;
  onAvailable?(): void;
  post(banner: FactoryBanner, callbacks: FactoryBannerCallbacks): { close(): void };
  open(target: FactoryNotificationTarget): void;
  translate(key: string, values?: Record<string, string | number>): string;
  projectName?(id: string): string | undefined;
  now?(): number;
}

interface AskBanner {
  opening: number;
  openedAt?: string;
  id: string;
  item: string | null;
  group: string;
  banner: FactoryBanner;
  target: FactoryNotificationTarget;
}

const FOLD_MS = 10_000;
const closedKinds = new Set(['ask.answered', 'ask.withdrawn', 'ask.expired']);

export class FactoryAskNotifier {
  private snapshot?: FactoryNotificationSnapshot;
  private openAsks = new Map<string, NotificationAsk>();
  /* The work items reminded later: the snapshot's, then each change of a reminder. */
  private reminded = new Set<string>();
  private byOpening = new Map<number, NotificationAsk>();
  private announced = new Map<string, { seq: number; at?: string }>();
  private lastDelivered = 0;
  private projectionSeq = 0;
  private group?: { at: number; first: number; count: number; destinations: Set<string>; titles: string[]; coordinator: boolean; notification: { close(): void } };
  private generation = 0;
  private failed = false;
  private postNumber = 0;
  private permissionResult = 0;
  private badge: number | undefined;

  constructor(private readonly options: FactoryAskNotifierOptions) {}

  reset(): void {
    this.generation++;
    this.group?.notification.close();
    this.group = undefined;
    this.snapshot = undefined;
    this.openAsks.clear();
    this.reminded.clear();
    this.byOpening.clear();
    this.announced.clear();
    this.lastDelivered = 0;
    this.projectionSeq = 0;
    this.failed = false;
    this.postNumber = 0;
    this.permissionResult = 0;
    this.refreshBadge();
  }

  /** Refresh the open cards independently of the persisted delivery cursor.
   * A snapshot taken during replay can already include later events. */
  onSnapshot(snapshot: FactoryNotificationSnapshot): void {
    if (this.snapshot && this.snapshot.epoch !== snapshot.epoch) this.reset();
    if (this.projectionSeq > snapshot.as_of_seq) return;
    this.projectionSeq = snapshot.as_of_seq;
    this.snapshot = snapshot;
    this.openAsks = new Map(snapshot.open_asks.map(ask => [ask.ask_id, ask]));
    this.reminded = remindedWorkItemIds(snapshot.work_items, this.now());
    this.byOpening.clear();
    for (const ask of this.openAsks.values()) {
      if (ask.opened_seq) this.byOpening.set(ask.opened_seq, ask);
    }
    for (const [id, opening] of this.announced) {
      const ask = this.openAsks.get(id);
      if (!ask || (ask.opened_seq ? ask.opened_seq !== opening.seq : ask.opened_at !== opening.at)) this.announced.delete(id);
    }
    this.refreshBadge();
  }

  refreshBadge(force = false): void {
    const count = this.failed || !this.options.badgeEnabled() ? 0 : countOpenFactoryAsks(this.openAsks.values(), this.reminded);
    if (force || this.badge !== count) {
      this.options.setBadge(count);
      this.badge = count;
    }
  }

  /** macOS reports notifications allowed again, so an earlier failed delivery
   * no longer holds: the Dock count returns, and a later failure notifies again. */
  permissionRestored(): void {
    if (!this.failed) return;
    this.failed = false;
    this.refreshBadge(true);
  }

  onEvent(event: FactoryNotificationEvent): void {
    if (!this.snapshot || event.seq <= this.lastDelivered) return;
    if (event.kind === 'ask.opened' && event.seq > this.snapshot.as_of_seq) {
      throw new Error('An ask opening needs a current Factory snapshot');
    }
    this.lastDelivered = event.seq;
    const reminder = event.data.snoozed_until;
    if (event.kind === 'work_item.changed' && event.work_item_id && isNotificationRecord(reminder)
      && event.seq > this.snapshot.as_of_seq) {
      const until = typeof reminder.new === 'string' ? reminder.new : null;
      if (isRemindedLater({ snoozed_until: until }, this.now())) this.reminded.add(event.work_item_id);
      else this.reminded.delete(event.work_item_id);
      this.refreshBadge();
      return;
    }
    if (closedKinds.has(event.kind) && event.seq > this.projectionSeq) {
      this.projectionSeq = event.seq;
      const opening = event.data.opened_seq;
      // The numeric correlation survives sanitization of a producer's ask ID.
      const ask = typeof opening === 'number'
        ? this.byOpening.get(opening)
        : typeof event.data.ask_id === 'string' ? this.openAsks.get(event.data.ask_id) : undefined;
      if (ask) {
        this.openAsks.delete(ask.ask_id);
        if (ask.opened_seq) this.byOpening.delete(ask.opened_seq);
        this.announced.delete(ask.ask_id);
        this.refreshBadge();
      }
      return;
    }
    if (event.kind !== 'ask.opened' || !this.options.asksEnabled() || this.options.isFocused()) return;
    // Resolve the generation against the sidecar's open projection. A replay
    // can contain both the opening and its Auto answer, or an old opening for
    // an ID since reused. Neither should put an old ask on the person's Dock.
    const legacy = typeof event.data.ask_id === 'string' ? this.openAsks.get(event.data.ask_id) : undefined;
    const ask = this.byOpening.get(event.seq) ?? (legacy && !legacy.opened_seq && legacy.opened_at
      && legacy.opened_at === event.data.opened_at ? legacy : undefined);
    if (!ask || !countsAsOpenFactoryAsk(ask)) return;
    const notice = this.describeOpening(ask, event);
    this.showOpening(notice);
  }

  private describeOpening(ask: NotificationAsk, event: FactoryNotificationEvent): AskBanner {
    const t = this.options.translate;
    const session = this.snapshot?.sessions.find(row => row.session_id === ask.session_id);
    const itemId = ask.work_item_id ?? session?.work_item_id ?? event.work_item_id ?? null;
    const item = this.snapshot?.work_items.find(row => row.id === itemId);
    /* A work item the snapshot doesn't list yet shows its short ID. */
    const title = item?.title ?? (itemId ? shortWorkItemId(itemId) : t('notifications.banner.coordinator', {
      project: this.options.projectName?.(ask.project_id) ?? ask.project_id,
    }));
    const agent = ask.agent_name ?? session?.name ?? t('notifications.banner.agent');
    // Use the redacted event preview for banner text. Raw card detail stays
    // in the window, and a secret question shows only who needs the user.
    const { grant, proposal, summary } = event.data;
    let body = t('asks.needsYou', { agent });
    if (!ask.secret) {
      if (ask.kind === 'permission' && isNotificationRecord(grant) && typeof grant.command === 'string' && grant.command) {
        body = t('notifications.banner.permission', { agent, command: grant.command });
      } else if (ask.kind === 'next_agent' && isNotificationRecord(proposal)
        && isOneOf(FLOW_AGENTS, proposal.flow_agent)) {
        const next = t('factoryInbox:agents.' + proposal.flow_agent);
        /* A first agent's proposal: Fix my PR's first agent is Review. */
        const first = !ask.session_id
          && proposesFirstAgent(proposal.flow_agent, isOneOf(WORK_KINDS, proposal.work_kind) ? proposal.work_kind : null)
          && proposal.harness === 'claude_code' && proposal.launch_mode === 'own_login';
        /* A coordinator's proposal names no session, and no agent finished
           before it, so the banner names the coordinator that proposed it, as
           its card does. */
        const proposer = typeof proposal.proposed_by_session_id === 'string' ? proposal.proposed_by_session_id : null;
        if (ask.launch_failure_reason || event.data.launch_failure_reason) body = t('startBox.answerFailed');
        else if (proposer) {
          const name = typeof proposal.proposed_by_name === 'string' && proposal.proposed_by_name ? proposal.proposed_by_name
            : this.snapshot?.sessions.find(row => row.session_id === proposer)?.name ?? t('factoryInbox:agents.coordinator');
          body = t('notifications.banner.proposed', { agent: name, next });
        } else if (first) body = next;
        else body = t('notifications.banner.next', { agent, next });
      } else if (typeof summary === 'string' && summary.trim()) {
        body = summary.startsWith(agent + ' ') || summary.startsWith(agent + '’') || summary.startsWith(agent + "'")
          ? summary : t('notifications.banner.summary', { agent, summary });
      }
    }

    const identity = { storeEpoch: this.snapshot!.epoch, openedSeq: ask.opened_seq ?? undefined, openedAt: ask.opened_seq ? undefined : ask.opened_at };
    /* The ask's own row tells an Anton agent's ask, so a click before the
       window's first snapshot still opens the agent's Chat. */
    const anton = ask.source === 'anton_stream' && ask.harness === 'anton' ? { anton: true as const } : {};
    let target: FactoryNotificationTarget;
    if (!itemId) {
      target = { ...identity, kind: 'coordinator', projectId: ask.project_id, askId: ask.ask_id, sessionId: ask.session_id ?? undefined, ...anton };
    } else if (!ask.session_id || ask.page_id || ask.kind === 'next_agent') {
      target = { ...identity, kind: 'work-item', workItemId: itemId, askId: ask.ask_id };
    } else {
      target = { ...identity, kind: 'agent', workItemId: itemId, sessionId: ask.session_id, askId: ask.ask_id, ...anton };
    }
    return { opening: event.seq, openedAt: ask.opened_at, id: ask.ask_id, item: itemId, group: itemId ? 'item:' + itemId : 'project:' + ask.project_id,
      banner: { title, body }, target };
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private showOpening(ask: AskBanner): void {
    const now = this.now();
    const previous = this.group && now - this.group.at < FOLD_MS ? this.group : undefined;
    const destinations = previous?.destinations ?? new Set<string>();
    const titles = previous?.titles ?? [];
    if (!destinations.has(ask.group)) {
      destinations.add(ask.group);
      if (titles.length < 3) titles.push(ask.banner.title.slice(0, 100));
    }
    const count = (previous?.count ?? 0) + 1;
    const first = previous?.first ?? ask.opening;
    const coordinator = Boolean(previous?.coordinator || !ask.item);
    const banner = count === 1 ? ask.banner : {
      title: this.options.translate(coordinator ? 'notifications.banner.combinedWithCoordinator' : 'notifications.banner.combined',
        { asks: count, items: destinations.size }),
      body: titles.join(', ') + (destinations.size > titles.length ? '…' : ''),
    };
    previous?.notification.close();
    const notification = this.post(banner, () => {
      if (count === 1) return ask.target;
      for (const opening of this.announced.values()) {
        if (opening.seq >= first && opening.seq <= ask.opening) return { kind: 'inbox', needsYou: true };
      }
      return { kind: 'inbox', needsYou: false };
    });
    if (notification) {
      this.announced.set(ask.id, { seq: ask.opening, at: ask.openedAt });
      this.group = { at: now, first, count, destinations, titles, coordinator, notification };
    }
  }

  /** Other Factory kinds use the same focus, Dock permission and click rules. */
  post(banner: FactoryBanner, target: FactoryNotificationTarget | (() => FactoryNotificationTarget)): { close(): void } | undefined {
    if (this.options.isFocused()) return;
    const generation = this.generation;
    const postNumber = ++this.postNumber;
    let failedThisPost = false;
    const failed = () => {
      if (this.generation !== generation || postNumber < this.permissionResult) return;
      failedThisPost = true;
      this.permissionResult = postNumber;
      if (!this.failed) {
        this.failed = true;
        this.refreshBadge();
        this.options.onFailed();
      }
    };
    try {
      const notification = this.options.post(banner, {
        click: () => {
          if (this.generation === generation) this.options.open(typeof target === 'function' ? target() : target);
        },
        failed,
        shown: () => {
          if (this.generation !== generation || failedThisPost || postNumber < this.permissionResult) return;
          this.permissionResult = postNumber;
          if (this.failed) {
            this.failed = false;
            this.refreshBadge(true);
            this.options.onAvailable?.();
          } else if (postNumber === 1) {
            this.refreshBadge(true);
          }
        },
      });
      if (postNumber === 1 && !this.failed) this.refreshBadge(true);
      return notification;
    } catch {
      failed();
      return undefined;
    }
  }
}
