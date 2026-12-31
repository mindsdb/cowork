/*
 * A work item's Activity: one timeline, newest first, under day headings,
 * of the open asks, the agents' launches, pauses, Stops and ends, the comments sent
 * from the work item's pages and those the user wrote while it was a to-do,
 * its findings and description notes, and its creation (activityEntries in
 * workItemView.ts). An open ended card has no entry, since its agent's end
 * entry already says the agent ended without a hand-off; the card itself
 * shows with the other open asks. The Activity view shows the timeline
 * whole, with its filter chips, draws each comment's thread in the Library's
 * thread card (SendThreadCard) and a to-do comment's words under its line.
 * The open asks' cards sit in the page's right half on every view. The
 * right half's Activity card shows its newest
 * entries with "See all", a comment as its heading alone. A comment's mark
 * is the signed-in user's initials in both.
 */
import type { ReactNode } from 'react';
import { Check, CirclePlus, Power, SquareTerminal } from 'lucide-react';
import type { TraySendRow } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { isDraftPrAsk, isRepositoryAddAsk, shownKind, type FactoryAsk } from '../asks/types';
import { badgeVariants } from '../../components/ui/Badge';
import { Icon } from '../../components/ui/Icon';
import { cn } from '../../lib/cn';
import { agentTitle } from '../agents/agentsLabels';
import { effortLabel } from '../../code/reasoning';
import { Chip } from '../parts';
import { NoteGlyph, PageGlyph, PauseGlyph, StopGlyph } from '../parts/glyphs';
import { SendThreadCard } from '../library/SendThreads';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { clockTime, dateTitle, dayHeading, dayLabel, dayTitle, duration, stepTimeLabel, type Translate } from './inboxLabels';
import { harnessModel } from './WorkItemAgents';
import type { OpenFinding } from './WorkItemFindings';
import { useNow } from './useNow';
import {
  ACTIVITY_FILTERS, byDay, inFilter, plainLine, type ActivityEntry, type ActivityFilter, type CommentPage,
} from './workItemView';

const HOUR = 60 * 60_000;

/* Each entry's mark: an open ask is the amber dot of a state that waits on
   you, a comment the user's avatar, a finish the green check, the rest an
   icon in the muted ink: the terminal for a launch, the two bars for a
   pause, the stop square for a Stop and the power mark for an end without a hand-off. The avatar is the
   user's initials on a disc that fills the mark's ring, as the approved
   Activity board draws it. It is hidden from screen readers, as Cowork's
   own avatar is (UserMenu), since the heading's "You" names the writer. */
function EntryMark({ entry, userInitials }: { entry: ActivityEntry; userInitials: string }) {
  const { type } = entry;
  if (type === 'ask') return <span className="factory-wi-event__dot" />;
  if (type === 'noTicket' && !entry.byYou) return <Icon of={Check} size={12} />;
  if (type === 'noTicket' || type === 'comment' || type === 'todoComment') return <span className="factory-wi-event__avatar" aria-hidden="true">{userInitials}</span>;
  const icon = {
    launch: SquareTerminal, finish: Check, stop: entry.type === 'stop' && entry.wroteNote ? PauseGlyph : StopGlyph, end: Power, finding: PageGlyph, description: NoteGlyph, created: CirclePlus,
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
  skill_stop: 'workItemPage.activity.ask.skillStop',
  next_agent: 'workItemPage.activity.ask.nextAgent',
  question: 'workItemPage.activity.ask.question',
  permission: 'workItemPage.activity.ask.permission',
  reaches_people: 'workItemPage.activity.ask.reachesPeople',
  session_close: 'workItemPage.activity.ask.sessionClose',
};

/* "2 min ago" within the hour today, else the day as dayLabel writes it,
   "today, 9:02 PM" or "Sat, Dec 12". Under a day's heading (`underDay`),
   an entry shows its clock time, since the heading already names the day. */
export function entryTime(t: Translate, at: string, now: number, locale: string, underDay = false): string {
  const today = new Date(at).toDateString() === new Date(now).toDateString();
  if (today && now - Date.parse(at) < HOUR) return t('workItemPage.activity.ago', { time: duration(t, at, now) });
  return underDay ? clockTime(at, locale) : dayLabel(at, now, locale);
}

export function agentName(t: Translate, agent: { name: string; flow_agent: string } | undefined, fallback: string | null | undefined): string {
  return agent ? agentTitle(t, agent) : fallback || t('workItemPage.activity.anAgent');
}

/* Stand-ins for the agent, the page title and a draft PR's branch in a
   translated sentence, so each language keeps its own word order around the
   two strong names and the branch, which reads as code. */
const AGENT_SLOT = '\u0000';
const TITLE_SLOT = '\u0001';
const HEAD_SLOT = '\u0002';

/* What fills the title and branch slots, where the sentence has them. */
interface SlotValues {
  title?: string;
  head?: string;
}

function withNames(text: string, agent: string, { title, head }: SlotValues = {}): ReactNode {
  const parts: ReactNode[] = [];
  let plain = '';
  [...text].forEach((char, index) => {
    const name = char === AGENT_SLOT ? <b key={index}>{agent}</b> : char === TITLE_SLOT ? <b key={index}>{title}</b>
      : char === HEAD_SLOT ? <code key={index}>{head}</code> : null;
    if (!name) {
      plain += char;
      return;
    }
    if (plain) parts.push(plain);
    plain = '';
    parts.push(name);
  });
  if (plain) parts.push(plain);
  return <>{parts}</>;
}

/* A comment's heading, by the page it was made on: "You commented on
   {title}", "You commented on the description", or, for a page the work
   item no longer lists, "You commented on a page". */
const COMMENT_WORDS: Readonly<Record<CommentPage['on'], string>> = {
  page: 'workItemPage.activity.commented',
  description: 'workItemPage.activity.commentedOnDescription',
  other: 'workItemPage.activity.commentedOnPage',
};

/* A stop's words: a pause's when the agent wrote its note first, and the
   user's when the window asked for it. */
const STOP_WORDS = {
  pause: { own: 'workItemPage.activity.paused', byYou: 'workItemPage.activity.youPaused', byYouUnnamed: 'workItemPage.activity.youPausedAnAgent' },
  stop: { own: 'workItemPage.activity.stopped', byYou: 'workItemPage.activity.youStopped', byYouUnnamed: 'workItemPage.activity.youStoppedAnAgent' },
} as const;

/* The entry's words, with its agent and its page title in the strong ink. */
function entryText(t: Translate, entry: ActivityEntry): ReactNode {
  const say = (key: string, agent: string, title?: string) =>
    withNames(t(key, { agent: AGENT_SLOT, title: TITLE_SLOT }), agent, { title });
  switch (entry.type) {
    case 'noTicket': return withNames(t('workItemPage.activity.noTicket', { name: AGENT_SLOT }), entry.by);
    case 'ask': {
      const agent = agentName(t, entry.agent, entry.ask.agent_name);
      /* A draft PR ask names the branch it pushes and the repository it
         opens the PR on, and so does a kept card that copies one. */
      const kept = entry.ask.kept?.shown;
      const draft = isDraftPrAsk(entry.ask) ? entry.ask.draft_pr : kept?.shows === 'draft_pr' ? kept.draft_pr : null;
      if (draft) {
        const { head, repo } = draft;
        return withNames(t('workItemPage.activity.ask.draftPr', { agent: AGENT_SLOT, head: HEAD_SLOT, repo }), agent, { head });
      }
      if (isRepositoryAddAsk(entry.ask)) {
        return withNames(t('workItemPage.activity.ask.repositoryAdd', { agent: AGENT_SLOT, name: entry.ask.repository_add.name }), agent, {});
      }
      /* A kept card reads as the ask it copies (shownKind). */
      return say(ASK_WORDS[shownKind(entry.ask)] ?? 'workItemPage.activity.ask.other', agent);
    }
    case 'launch': return say('workItemPage.activity.started', agentTitle(t, entry.agent));
    case 'finish': return say('workItemPage.activity.finished', agentName(t, entry.agent, null));
    case 'stop': {
      const words = STOP_WORDS[entry.wroteNote ? 'pause' : 'stop'];
      /* "You stopped {agent}" names the agent mid-sentence, so an agent the
         work item no longer lists takes the sentence that names none. */
      if (entry.byYou && !entry.agent) return t(words.byYouUnnamed);
      return say(entry.byYou ? words.byYou : words.own, agentName(t, entry.agent, null));
    }
    case 'end': return say('workItemPage.activity.endedWithoutHandoff', agentName(t, entry.agent, null));
    case 'comment': return say(COMMENT_WORDS[entry.page.on], '', entry.page.on === 'page' ? entry.page.title : undefined);
    case 'todoComment': return t('workItemPage.activity.youCommented');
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

/* A comment's thread in the Library's thread card: its passages, each over
   the user's note, or the message it typed when some of its notes left the
   tray, then the reply under the agent's title, which `writer` gives. */
function CommentThread({ send, writer }: { send: TraySendRow; writer: string }) {
  return <SendThreadCard sendId={send.send_id} passages={send.sent_notes} message={sentMessage(send)} writer={writer} reply={send.reply} />;
}

export interface ActivityListProps {
  entries: ActivityEntry[];
  models: readonly ModelPickerSource[] | undefined;
  onOpenFinding: OpenFinding;
  /* Draws the day headings and the launches' chips: the Activity view. */
  full?: boolean;
  /* The signed-in user's initials, a comment's mark (accountInitials), or
     empty while the account loads. */
  userInitials: string;
}

export function ActivityList({ entries, models, onOpenFinding, full = false, userInitials }: ActivityListProps) {
  const { t, i18n } = useTranslation('factoryInbox');
  const { t: agentsT } = useTranslation('factoryAgents');
  const now = useNow();
  const locale = i18n.language;
  const row = (entry: ActivityEntry) => {
    const picks = full && entry.type === 'launch'
      ? launchPicks(harnessModel(agentsT, entry.launched, models), entry.launched.pick?.effort, entry.launched.harness === 'anton') : null;
    const thread = full && entry.type === 'comment' && hasThread(entry.send);
    /* A to-do comment's words, which the view shows under its line. */
    const body = full && entry.type === 'todoComment' ? entry.comment.body : '';
    const text = entryText(t, entry);
    const time = entry.type === 'noTicket' ? (full ? clockTime(entry.at, locale) : stepTimeLabel(entry.at, now, locale))
      : entryTime(t, entry.at, now, locale, full);
    /* The full date and time, on the time's hover. */
    const title = dateTitle(entry.at, locale);
    /* The card reads the time on the line, after the words; the view puts
       it at the line's end. */
    const words = full ? text : <>{text} <span className="factory-wi-event__ago" title={title}>· {time}</span></>;
    return <li key={entry.key} className="factory-wi-event" data-type={entry.type}>
      <span className="factory-wi-event__icon"><EntryMark entry={entry} userInitials={userInitials} /></span>
      {entry.type === 'finding'
        ? <button type="button" className="factory-wi-event__text factory-wi-event__open"
          onClick={() => onOpenFinding(entry.page)}>{words}</button>
        : <span className="factory-wi-event__text">{words}{picks && <Chip>{picks}</Chip>}</span>}
      {full && <span className="factory-wi-event__time" title={title}>{time}</span>}
      {((entry.type === 'description' && entry.added) || thread || body)
        && <div className="factory-wi-event__more">
        {entry.type === 'description' && entry.added && <q className="factory-wi-event__quote">{plainLine(entry.added)}</q>}
        {thread && entry.type === 'comment' && <CommentThread send={entry.send} writer={agentName(t, entry.agent, null)} />}
        {body && <p className="factory-wi-event__body">{body}</p>}
      </div>}
    </li>;
  };
  if (!full) return <ul className="factory-wi-events">{entries.map(row)}</ul>;
  return <div className="factory-wi-days">
    {byDay(entries).map(({ day, entries: dayEntries }) => {
      const today = day === new Date(now).toDateString();
      /* "Today", else the day with its weekday ("Mon, Dec 14"), with the full date on its hover. */
      const heading = today ? t('workItemPage.activity.today') : dayHeading(dayEntries[0].at, now, locale);
      return <section key={day} aria-label={heading}>
        <h3 className="factory-wi-day" title={dayTitle(dayEntries[0].at, locale)}>{heading}</h3>
        <ul className="factory-wi-events factory-wi-events--full">{dayEntries.map(row)}</ul>
      </section>;
    })}
  </div>;
}

/* A filter is Badge's chip on a button, 24px high in the muted ink. */
const FILTER_CLASS = cn(badgeVariants({ shape: 'chip' }), 'h-[24px] px-[10px] text-ink-3 factory-wi-filter');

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
      {ACTIVITY_FILTERS.map(value => <button key={value} type="button" className={FILTER_CLASS}
        aria-pressed={value === filter} onClick={() => onFilter(value)}>{t('workItemPage.activity.filter.' + value)}</button>)}
    </div>
    {shown.length ? <ActivityList entries={shown} full {...rest} />
      : <p className="factory-wi-empty">{t('workItemPage.activity.empty')}</p>}
  </div>;
}
