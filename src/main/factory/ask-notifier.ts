import {
  CLAUDE_QUESTION_TOOL, FLOW_AGENTS, LINEAR_WRITE_KINDS, WORK_KINDS, isEditReopenReason, isOneOf, proposesFirstAgent, readDraftPr,
} from '../../shared/factory-contract';
import {
  claudeQuestionHeading, countOpenFactoryAsks, countsAsOpenFactoryAsk, isAntonApproval, isCodexTabQuestion, isNotificationRecord, isRemindedLater,
  lightsCoordinator, remindedWorkItemIds,
  type FactoryNotificationEvent, type FactoryNotificationSnapshot, type FactoryNotificationTarget,
  type NotificationAsk, type NotificationSession, type NotificationWorkItem,
} from '../../shared/factory-notifications';
import { approvalLine, shortText } from '../../shared/factory-one-line';
import { agentTitle } from './activity-notifier';
import { agentStep, plansAFix, shortWorkItemId, workItemAgents } from '../../shared/factory-worktree';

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
  /** Lights the Dock dot while an ask waits, and clears it otherwise. */
  setBadge(waiting: boolean): void;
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
  private badge: boolean | undefined;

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
    const waiting = !this.failed && this.options.badgeEnabled()
      && countOpenFactoryAsks(this.openAsks.values(), this.snapshot?.sessions ?? [], this.reminded) > 0;
    if (force || this.badge !== waiting) {
      this.options.setBadge(waiting);
      this.badge = waiting;
    }
  }

  /** macOS reports notifications allowed again, so an earlier failed delivery
   * no longer holds: the Dock dot returns, and a later failure notifies again. */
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
    /* A kept card copies an ask whose banner already showed, and no agent
       waits on it, so it counts on the badge but shows no banner. */
    if (!ask || !countsAsOpenFactoryAsk(ask) || ask.kind === 'kept_ask') return;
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
    const handle = ask.agent_name ?? session?.name;
    const agent = session ? agentTitle(t, { name: handle ?? session.name, flow_agent: session.flow_agent })
      : handle ?? t('notifications.banner.agent');
    // Use the redacted event preview for banner text. Raw card detail stays
    // in the window, and a secret question shows only who needs the user.
    const { grant, proposal, summary, handoff, questions } = event.data;
    /* The draft PR as the window's card reads it, so a preview that lost a
       field falls back to the summary. */
    const draftPr = readDraftPr(event.data.draft_pr);
    const linearLine = ask.kind === 'reaches_people'
      ? this.linearAskLine(event.data.linear_write, session ? this.flowAgentLabel(session) : agent) : null;
    let body = t('asks.needsYou', { agent });
    if (!ask.secret) {
      const question = this.hookQuestionHeading(ask, questions);
      if (ask.kind === 'permission' && isNotificationRecord(grant) && typeof grant.command === 'string' && grant.command) {
        body = t('notifications.banner.permission', { agent, command: grant.command });
      } else if (ask.kind === 'reaches_people' && draftPr) {
        /* A draft PR ask reads as the work item page's Activity line does,
           which names the asker by its kind, such as Build, not by its session. */
        body = t('factoryInbox:workItemPage.activity.ask.draftPr', {
          agent: t('factoryInbox:agents.' + draftPr.agent), head: draftPr.head, repo: draftPr.repo,
        });
      } else if (linearLine) {
        body = linearLine;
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
        /* A reopen for the person's own edit is no failure: the banner reads
           as for a fresh ask. */
        const reopened = ask.launch_failure_reason || event.data.launch_failure_reason;
        if (reopened && !isEditReopenReason(typeof reopened === 'string' ? reopened : null)) body = t('startBox.answerFailed');
        else if (proposer) {
          const name = typeof proposal.proposed_by_name === 'string' && proposal.proposed_by_name ? proposal.proposed_by_name
            : t('factoryInbox:agents.coordinator');
          const row = this.snapshot?.sessions.find(candidate => candidate.session_id === proposer);
          body = t('notifications.banner.proposed', { agent: row ? agentTitle(t, { ...row, name }) : name, next });
        } else if (first) body = next;
        else body = t('notifications.banner.next', { agent, next });
      } else if (isCodexTabQuestion(ask)) {
        /* A Codex tab's Plan mode question, whose summary is only its tool's
           name, reads as its card does. */
        body = t('notifications.banner.summary', { agent, summary: t('asks.codexTabQuestion') });
      } else if (ask.kind === 'plan_review' && ask.harness === 'claude_code' && handoff == null) {
        /* A Claude Code agent's own plan (isHookPlan in the renderer's
           asks/types.ts). Cowork's own plan asks carry a hand-off. */
        body = this.hookPlanReady(session, item);
      } else if (question) {
        body = t('notifications.banner.summary', { agent, summary: shortText(question) });
      } else if (typeof summary === 'string' && summary.trim()) {
        /* A banner is plain text, so a summary or a question of many lines
           of Markdown reads by the one line its card's heading reads. The
           sidecar opens some summaries with the agent's session name, as in
           "build-3f9a1c2e proposes 2 changes to your work items". */
        const line = isAntonApproval(ask) ? approvalLine(summary) : shortText(summary);
        const opener = [handle, agent].find(name => name && [' ', '’', "'"].some(next => line.startsWith(name + next)));
        body = opener ? agent + line.slice(opener.length) : t('notifications.banner.summary', { agent, summary: line });
      }
    }

    const identity = { storeEpoch: this.snapshot!.epoch, openedSeq: ask.opened_seq ?? undefined, openedAt: ask.opened_seq ? undefined : ask.opened_at };
    /* The ask's own row tells an Anton agent's ask, so a click before the
       window's first snapshot still opens the agent's Chat. A Linear tool
       opens its card itself, not Anton's stream, and the Chat shows that
       card too. */
    const anton = ask.harness === 'anton' && (ask.source === 'anton_stream' || linearLine) ? { anton: true as const } : {};
    let target: FactoryNotificationTarget;
    if (!itemId) {
      target = { ...identity, kind: 'coordinator', projectId: ask.project_id, askId: ask.ask_id, sessionId: ask.session_id ?? undefined,
        ...(lightsCoordinator(ask) && { section: 'chat' as const }), ...anton };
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

  /* A Claude Code agent's own plan names its tool in the summary, so the
     banner reads the plan's ready line by the asking agent's row and the
     step it is at on its work item, as its Needs you row does
     (hookPlanWords in the renderer's asks/askHeading.tsx): "Build’s plan is
     ready", and "Review’s fix plan is ready" at Review's Fix plan step.
     Without the row the line names no agent. */
  private hookPlanReady(session: NotificationSession | undefined, item: NotificationWorkItem | undefined): string {
    const t = this.options.translate;
    if (!session) return t('asks.plan.readyNoAgent');
    const agent = this.flowAgentLabel(session);
    const fix = item !== undefined && session.flow_agent !== undefined
      && plansAFix(session.flow_agent, agentStep(item, this.workItemAgents(item), session));
    return t(fix ? 'asks.plan.fixReady' : 'asks.plan.ready', { agent });
  }

  /* An agent by its kind, such as Build, or by its session's name for a kind
     this build doesn't name. */
  private flowAgentLabel(session: NotificationSession): string {
    return isOneOf(FLOW_AGENTS, session.flow_agent) ? this.options.translate('factoryInbox:agents.' + session.flow_agent) : session.name;
  }

  /* A Linear ask's summary is the sidecar's own English, so the banner reads
     as the Inbox's New line does (newLineText in the renderer's
     inbox/inboxLabels.ts), by the kind of write its preview carries:
     "Plan asks to create this work item’s Linear ticket". A preview that was
     cut to plain text or lost the issue it writes to, or a kind this build
     doesn't know, says only that the agent asks to reach other people. Null
     for any other ask. */
  private linearAskLine(write: unknown, agent: string): string | null {
    if (write == null) return null;
    const t = this.options.translate;
    const { kind, parent, issue }: Record<string, unknown> = isNotificationRecord(write) ? write : {};
    if (kind === 'ticket') return t('factoryInbox:newLine.ask.linear_ticket', { agent });
    const target = kind === 'sub_issues' ? parent : issue;
    if (!isOneOf(LINEAR_WRITE_KINDS, kind) || typeof target !== 'string' || !target) {
      return t('factoryInbox:newLine.unnamed.reachesPeople', { agent });
    }
    return t('factoryInbox:newLine.ask.linear_' + kind, { agent, target });
  }

  /* The snapshot's agents on `item`, in its order (workItemAgents). */
  private workItemAgents(item: NotificationWorkItem): NotificationSession[] {
    const sessions = this.snapshot?.sessions ?? [];
    return workItemAgents({ session_ids: item.session_ids ?? [] }, new Map(sessions.map(row => [row.session_id, row])),
      sessions.filter(row => row.work_item_id === item.id));
  }

  /* A Claude Code agent's own question (isHookQuestion in the renderer's
     asks/types.ts) names its tool in the summary, so the banner reads its one
     question's text, counts several, or says it asks in its Terminal, as its
     card does (claudeQuestionHeading). A question whose preview lost its
     text reads as one with none. Null for any other ask, and for a form an
     MCP server asks for, which has no questions and keeps the summary that
     names the server. */
  private hookQuestionHeading(ask: NotificationAsk, questions: unknown): string | null {
    if (ask.kind !== 'question' || ask.source !== 'hook' || ask.harness !== 'claude_code') return null;
    const texts = Array.isArray(questions)
      ? questions.map(question => isNotificationRecord(question) && typeof question.text === 'string' ? question.text : '') : [];
    if (texts.length === 0 && ask.summary !== CLAUDE_QUESTION_TOOL) return null;
    return claudeQuestionHeading(texts, this.options.translate);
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
      for (const [id, opening] of this.announced) {
        const current = this.openAsks.get(id);
        if (opening.seq >= first && opening.seq <= ask.opening && current && countsAsOpenFactoryAsk(current)) return { kind: 'inbox', needsYou: true };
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
