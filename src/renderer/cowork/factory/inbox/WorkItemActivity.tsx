/*
 * A work item's Activity: one timeline, newest first, under day headings,
 * of what the window holds today (activityEntries in workItemView.ts). The
 * Activity view shows it whole, with its filter chips, and draws the open
 * asks' cards under the newest open ask. The right panel's Activity card shows
 * its newest entries with "See all".
 */
import type { ReactNode } from 'react';
import { Check, CirclePlus, SquareTerminal } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { isDraftPrAsk, type FactoryAsk } from '../asks/types';
import { Icon } from '../../components/ui/Icon';
import { agentTitle } from '../agents/agentsLabels';
import { effortLabel } from '../../code/reasoning';
import { Chip } from '../parts';
import { NoteGlyph, PageGlyph } from '../parts/glyphs';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { clockTime, dayLabel, duration, type Translate } from './inboxLabels';
import { harnessModel, type OpenFinding } from './WorkItemAgents';
import { useNow } from './useNow';
import { ACTIVITY_FILTERS, byDay, inFilter, plainLine, type ActivityEntry, type ActivityFilter } from './workItemView';

const HOUR = 60 * 60_000;

/* Each entry's mark: an open ask is the amber dot of a state that waits on
   you, a finish the green check, the rest an icon in the muted ink. */
function EntryMark({ type }: { type: ActivityEntry['type'] }) {
  if (type === 'ask') return <span className="factory-wi-event__dot" />;
  const icon = { launch: SquareTerminal, finish: Check, finding: PageGlyph, description: NoteGlyph, created: CirclePlus }[type];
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

function agentName(t: Translate, agent: { name: string; flow_agent: string } | undefined, fallback: string | null | undefined): string {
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

/* The entry's words, with its agent and its page title in the strong ink. */
function entryText(t: Translate, entry: ActivityEntry): ReactNode {
  const say = (key: string, agent: string, title?: string) =>
    withNames(t(key, { agent: AGENT_SLOT, title: TITLE_SLOT }), agent, { title });
  switch (entry.type) {
    case 'ask': {
      const agent = agentName(t, entry.agent, entry.ask.agent_name);
      /* A draft PR ask names the branch it pushes and the repository it opens the PR on. */
      if (isDraftPrAsk(entry.ask)) {
        const { head, repo } = entry.ask.draft_pr;
        return withNames(t('workItemPage.activity.ask.draftPr', { agent: AGENT_SLOT, head: HEAD_SLOT, repo }), agent, { head });
      }
      return say(ASK_WORDS[entry.ask.kind] ?? 'workItemPage.activity.ask.other', agent);
    }
    case 'launch': return say('workItemPage.activity.started', agentTitle(t, entry.agent));
    case 'finish': return say('workItemPage.activity.finished', agentTitle(t, entry.agent));
    case 'finding': return say('workItemPage.activity.wrote', agentName(t, entry.agent, entry.page.writer_name), entry.page.title);
    case 'description':
      return say('workItemPage.activity.description', agentName(t, entry.agent, entry.version.actor_name ?? entry.version.actor.name));
    case 'created': return entry.agent ? say('workItemPage.activity.createdBy', agentTitle(t, entry.agent)) : t('workItemPage.activity.created');
  }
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
      ? launchPicks(harnessModel(agentsT, entry.agent, models), entry.agent.pick?.effort, entry.agent.harness === 'anton') : null;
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
      {((entry.type === 'description' && entry.added) || (full && entry === firstAsk && asks)) && <div className="factory-wi-event__more">
        {entry.type === 'description' && entry.added && <q className="factory-wi-event__quote">{plainLine(entry.added)}</q>}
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
