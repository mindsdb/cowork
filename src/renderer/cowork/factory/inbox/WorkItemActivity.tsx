/*
 * A work item's Activity: one timeline, newest first, under day headings,
 * of the open asks, the agents' launches, Stops and ends, the comments sent
 * from the work item's pages, its findings and description notes, and its
 * creation (activityEntries in workItemView.ts). The Activity view shows it
 * whole, with its filter chips, draws each comment's passages, notes and
 * reply, and draws the open asks' cards under the newest open ask. The right
 * panel's Activity card shows its newest entries with "See all".
 */
import type { ReactNode } from 'react';
import { Check, CirclePlus, Power, SquareTerminal } from 'lucide-react';
import type { TraySendRow } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import type { FactoryAsk } from '../asks/types';
import { Icon } from '../../components/ui/Icon';
import { agentTitle } from '../agents/agentsLabels';
import { effortLabel } from '../../code/reasoning';
import { Chip } from '../parts';
import { BubbleGlyph, NoteGlyph, PageGlyph, StopGlyph } from '../parts/glyphs';
import { ThreadReply } from '../library/SendThreads';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { clockTime, dayLabel, duration, type Translate } from './inboxLabels';
import { harnessModel, type OpenFinding } from './WorkItemAgents';
import { useNow } from './useNow';
import { ACTIVITY_FILTERS, byDay, inFilter, plainLine, type ActivityEntry, type ActivityFilter } from './workItemView';

const HOUR = 60 * 60_000;

/* Each entry's mark: an open ask is the amber dot of a state that waits on
   you, a finish the green check, the rest an icon in the muted ink: the
   terminal for a launch, the stop square for a Stop, the power mark for an
   end without a hand-off, and the speech bubble for a comment. */
function EntryMark({ type }: { type: ActivityEntry['type'] }) {
  if (type === 'ask') return <span className="factory-wi-event__dot" />;
  const icon = {
    launch: SquareTerminal, finish: Check, stop: StopGlyph, end: Power, comment: BubbleGlyph, finding: PageGlyph,
    description: NoteGlyph, created: CirclePlus,
  }[type];
  return <Icon of={icon} size={12} className={type === 'finish' ? 'factory-wi-event__done' : undefined} />;
}

/* A launch's one chip: "Claude Code · Opus 5.5 · Xhigh". */
function launchPicks(picks: string | null, effort: string | null | undefined, anton: boolean): string | null {
  return [picks, effort && !anton ? effortLabel(effort) : null].filter(Boolean).join(' · ') || null;
}

const ASK_WORDS: Readonly<Partial<Record<FactoryAsk['kind'], string>>> = {
  plan_review: 'workItemPage.activity.ask.planReview',
  sign_off: 'workItemPage.activity.ask.signOff',
  next_agent: 'workItemPage.activity.ask.nextAgent',
  question: 'workItemPage.activity.ask.question',
  permission: 'workItemPage.activity.ask.permission',
  reaches_people: 'workItemPage.activity.ask.reachesPeople',
  session_close: 'workItemPage.activity.ask.sessionClose',
};

/* "2 min ago" within the hour, the clock time later today, else the day. */
export function entryTime(t: Translate, at: string, now: number, locale: string): string {
  const today = new Date(at).toDateString() === new Date(now).toDateString();
  if (today && now - Date.parse(at) < HOUR) return t('workItemPage.activity.ago', { time: duration(t, at, now) });
  return today ? clockTime(at, locale) : dayLabel(at, now, locale);
}

export function agentName(t: Translate, agent: { name: string; flow_agent: string } | undefined, fallback: string | null | undefined): string {
  return agent ? agentTitle(t, agent) : fallback || t('workItemPage.activity.anAgent');
}

/* Stand-ins for the agent and the page title in a translated sentence, so
   each language keeps its own word order around the two strong names. */
const AGENT_SLOT = '\u0000';
const TITLE_SLOT = '\u0001';

function withNames(text: string, agent: string, title?: string): ReactNode {
  const parts: ReactNode[] = [];
  text.split(AGENT_SLOT).forEach((piece, index) => {
    if (index > 0) parts.push(<b key={'agent' + index}>{agent}</b>);
    piece.split(TITLE_SLOT).forEach((part, slot) => {
      if (slot > 0) parts.push(<b key={'title' + index + '-' + slot}>{title}</b>);
      if (part) parts.push(part);
    });
  });
  return <>{parts}</>;
}

/* The entry's words, with its agent and its page title in the strong ink. */
function entryText(t: Translate, entry: ActivityEntry): ReactNode {
  const say = (key: string, agent: string, title?: string, vars?: Record<string, unknown>) =>
    withNames(t(key, { ...vars, agent: AGENT_SLOT, title: TITLE_SLOT }), agent, title);
  switch (entry.type) {
    case 'ask': return say(ASK_WORDS[entry.ask.kind] ?? 'workItemPage.activity.ask.other', agentName(t, entry.agent, entry.ask.agent_name));
    case 'launch': return say('workItemPage.activity.started', agentTitle(t, entry.agent));
    case 'finish': return say('workItemPage.activity.finished', agentName(t, entry.agent, null));
    case 'stop': return say('workItemPage.activity.stopped', agentName(t, entry.agent, null));
    case 'end': return say('workItemPage.activity.endedWithoutHandoff', agentName(t, entry.agent, null));
    case 'comment': return say('workItemPage.activity.comment', agentName(t, entry.agent, entry.send.agent_name), undefined,
      { count: entry.send.note_count });
    case 'finding': return say('workItemPage.activity.wrote', agentName(t, entry.agent, entry.page.writer_name), entry.page.title);
    case 'description':
      return say('workItemPage.activity.description', agentName(t, entry.agent, entry.version.actor_name ?? entry.version.actor.name));
    case 'created': return entry.agent ? say('workItemPage.activity.createdBy', agentTitle(t, entry.agent)) : t('workItemPage.activity.created');
  }
}

/* The text a comment's thread shows for what the user sent: the message the
   send typed once a note it carried has left the tray, since the passages
   that are left no longer say everything it sent; else null, and the thread
   shows each passage with its note. */
function sentMessage(send: TraySendRow): string | null {
  return send.sent_notes.length < send.note_count ? send.sent_message : null;
}

/* Whether a comment has a thread to show under its line. */
function hasThread(send: TraySendRow): boolean {
  return send.sent_notes.length > 0 || sentMessage(send) !== null || Boolean(send.reply);
}

/* A comment's passages, each with the user's note, or the message it typed
   when some of its notes left the tray, then the reply of the agent, whom
   `writer` names. */
function CommentThread({ send, writer }: { send: TraySendRow; writer: string }) {
  const message = sentMessage(send);
  return <>
    {message !== null
      ? <div className="factory-wi-comment"><ThreadReply text={message} /></div>
      : send.sent_notes.map(note => <div key={note.note_id} className="factory-wi-comment">
        <blockquote>{note.anchor.end_quote === null ? note.anchor.quote : `${note.anchor.quote}…${note.anchor.end_quote}`}</blockquote>
        {note.note && <p>{note.note}</p>}
      </div>)}
    {send.reply && <div className="factory-wi-comment__reply">
      <strong>{writer}</strong>
      <ThreadReply text={send.reply} />
    </div>}
  </>;
}

export interface ActivityListProps {
  entries: ActivityEntry[];
  models: readonly ModelPickerSource[] | undefined;
  onOpenFinding: OpenFinding;
  /* The open asks' cards, drawn under the newest open ask. */
  asks?: ReactNode;
  /* Draws the day headings and the launches' chips: the Activity view. */
  full?: boolean;
}

export function ActivityList({ entries, models, onOpenFinding, asks, full = false }: ActivityListProps) {
  const { t, i18n } = useTranslation('factoryInbox');
  const { t: agentsT } = useTranslation('factoryAgents');
  const now = useNow();
  const locale = i18n.language;
  const firstAsk = entries.find(entry => entry.type === 'ask');
  const row = (entry: ActivityEntry) => {
    const picks = full && entry.type === 'launch'
      ? launchPicks(harnessModel(agentsT, entry.launched, models), entry.launched.pick?.effort, entry.launched.harness === 'anton') : null;
    const thread = full && entry.type === 'comment' && hasThread(entry.send);
    const text = entryText(t, entry);
    const time = entryTime(t, entry.at, now, locale);
    /* The card reads the time on the line, after the words; the view puts
       it at the line's end. */
    const words = full ? text : <>{text} <span className="factory-wi-event__ago">· {time}</span></>;
    return <li key={entry.key} className="factory-wi-event" data-type={entry.type}>
      <span className="factory-wi-event__icon"><EntryMark type={entry.type} /></span>
      {entry.type === 'finding'
        ? <button type="button" className="factory-wi-event__text factory-wi-event__open"
          onClick={event => onOpenFinding(entry.page, event.metaKey || event.ctrlKey)}>{words}</button>
        : <span className="factory-wi-event__text">{words}{picks && <Chip>{picks}</Chip>}</span>}
      {full && <span className="factory-wi-event__time">{time}</span>}
      {((entry.type === 'description' && entry.added) || thread || (full && entry === firstAsk && asks)) && <div className="factory-wi-event__more">
        {entry.type === 'description' && entry.added && <q className="factory-wi-event__quote">{plainLine(entry.added)}</q>}
        {thread && entry.type === 'comment' && <CommentThread send={entry.send} writer={agentName(t, entry.agent, entry.send.agent_name)} />}
        {full && entry === firstAsk && asks}
      </div>}
    </li>;
  };
  if (!full) return <ul className="factory-wi-events">{entries.map(row)}</ul>;
  return <div className="factory-wi-days">
    {byDay(entries).map(({ day, entries: dayEntries }) => {
      const today = day === new Date(now).toDateString();
      return <section key={day} aria-label={today ? t('workItemPage.activity.today') : dayLabel(dayEntries[0].at, now, locale)}>
        <h3 className="factory-wi-day">{today ? t('workItemPage.activity.today') : dayLabel(dayEntries[0].at, now, locale)}</h3>
        <ul className="factory-wi-events factory-wi-events--full">{dayEntries.map(row)}</ul>
      </section>;
    })}
  </div>;
}

export interface ActivityViewProps extends Omit<ActivityListProps, 'full'> {
  filter: ActivityFilter;
  onFilter: (filter: ActivityFilter) => void;
}

/* The Activity view: the filter chips over the timeline. */
export function ActivityView({ filter, onFilter, entries, ...rest }: ActivityViewProps) {
  const { t } = useTranslation('factoryInbox');
  const shown = entries.filter(entry => inFilter(entry, filter));
  return <div className="factory-wi-activity">
    <div className="factory-wi-filters" role="group" aria-label={t('workItemPage.activity.filters')}>
      {ACTIVITY_FILTERS.map(value => <button key={value} type="button" className="factory-chip factory-wi-filter"
        aria-pressed={value === filter} onClick={() => onFilter(value)}>{t('workItemPage.activity.filter.' + value)}</button>)}
    </div>
    {shown.length ? <ActivityList entries={shown} full {...rest} />
      : <p className="factory-wi-empty">{t('workItemPage.activity.empty')}</p>}
  </div>;
}
