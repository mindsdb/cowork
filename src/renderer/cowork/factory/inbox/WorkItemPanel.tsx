/*
 * The work item page's right panel: Description, Properties, Steps, Time and
 * cost, and Activity, each a card that folds from its caret. The Activity
 * view leaves the Activity card out, since the timeline fills the main
 * column there.
 */
import { useId, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { Icon } from '../../components/ui/Icon';
import { agentTitle, dollars } from '../agents/agentsLabels';
import { PartTime, StateDot } from '../parts';
import { dotState } from '../parts/StateDot';
import { clockTime, hoursAndMinutes, stepWords, type Translate } from './inboxLabels';
import type { InboxAgent } from './inboxModel';
import type { CostSummary, StepRow } from './workItemView';

export interface PanelCardProps {
  title: string;
  /* A muted count after the title, such as the Library page's notes. */
  count?: number;
  action?: ReactNode;
  /* The fold, when the page holds it: Properties unfolds for P and D. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

export function PanelCard({ title, count, action, open: held, onOpenChange, children }: PanelCardProps) {
  const [own, setOwn] = useState(true);
  const open = held ?? own;
  const setOpen = onOpenChange ?? setOwn;
  const id = useId();
  /* A group, not a region: the panel is the landmark, and the Description
     card's text is its own region. */
  return <section role="group" className="factory-wi-card" aria-labelledby={id + 'title'}>
    <div className="factory-wi-card__head">
      <button type="button" className="factory-wi-card__toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <Icon of={ChevronDown} size={14} className="factory-wi-card__caret" />
        <b id={id + 'title'}>{title}</b>
        {count !== undefined && <span className="factory-wi-card__count">{count}</span>}
      </button>
      {action}
    </div>
    <div id={id} hidden={!open} className="factory-wi-card__body">{children}</div>
  </section>;
}

export function StepsCard({ rows }: { rows: StepRow[] }) {
  const { t } = useTranslation('factoryInbox');
  if (!rows.length) return <p className="factory-wi-empty">{t('workItemPage.steps.none')}</p>;
  return <ul className="factory-wi-steps">
    {rows.map(row => {
      const step = row.step ? t('steps.' + row.step, { defaultValue: stepWords(row.step) }) : null;
      const label = row.state === 'done' ? t('workItemPage.steps.done')
        : row.state === 'not_started' ? t('workItemPage.steps.notStarted')
          : row.state === 'waiting' ? (step ? t('workItemPage.steps.waitsOnYouStep', { step }) : t('workItemPage.steps.waitsOnYou'))
            : step ?? t('workItemPage.steps.current');
      return <li key={row.agent} className="factory-wi-step" data-state={row.state}>
        <span className="factory-wi-step__mark" aria-hidden="true" />
        <span>{t('agents.' + row.agent)}</span>
        <span className="factory-wi-step__state">{label}</span>
      </li>;
    })}
  </ul>;
}

/* An agent's span: "9:52 AM to now" while it runs or waits, "9:14 to
   9:52 AM" once it stopped or finished, and its working time while it
   sits idle. */
function span(t: Translate, agent: InboxAgent, workSeconds: number, locale: string): { kind: 'running' | 'done' | 'stopped' | 'idle' | 'failed'; value: string } | null {
  const from = agent.launched_at;
  if (agent.group === 'idle') return { kind: 'idle', value: hoursAndMinutes(t, workSeconds) };
  if (!from) return null;
  if (agent.group === 'working' || agent.group === 'needs_you') {
    return { kind: 'running', value: t('workItemPage.cost.toNow', { from: clockTime(from, locale) }) };
  }
  const kind = agent.state === 'failed' ? 'failed' : agent.group === 'stopped' ? 'stopped' : 'done';
  return { kind, value: clockSpan(t, from, agent.state_since, locale) };
}

/* "9:14 to 9:52 AM": the start drops its AM or PM where the end shares it
   and the locale writes it last. */
export function clockSpan(t: Translate, from: string, to: string, locale: string): string {
  const format = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' });
  const start = format.formatToParts(new Date(from));
  const end = format.formatToParts(new Date(to));
  const period = (parts: Intl.DateTimeFormatPart[]) => parts.find(part => part.type === 'dayPeriod')?.value;
  const shared = start.at(-1)?.type === 'dayPeriod' && period(start) === period(end);
  const fromText = shared ? start.slice(0, -1).map(part => part.value).join('').trim() : clockTime(from, locale);
  return t('workItemPage.cost.span', { from: fromText, to: clockTime(to, locale) });
}

export function CostCard({ summary, workSeconds }: { summary: CostSummary; workSeconds: (agent: InboxAgent) => number }) {
  const { t, i18n } = useTranslation('factoryInbox');
  return <>
    <div className="factory-wi-cost__head">
      <span><i className="factory-wi-cost__key factory-wi-cost__key--work" aria-hidden="true" />{t('workItemPage.cost.work')}
        <b>{hoursAndMinutes(t, summary.workSeconds)}</b></span>
      <span><i className="factory-wi-cost__key factory-wi-cost__key--cost" aria-hidden="true" />{t('workItemPage.cost.cost')}
        <b>{t('workItemPage.cost.soFar', { cost: dollars(summary.usd) })}</b></span>
    </div>
    <ul className="factory-wi-cost__rows">
      {summary.rows.map(({ agent, usd, share }) => {
        const time = span(t, agent, workSeconds(agent), i18n.language);
        return <li key={agent.session_id} className="factory-wi-cost__row">
          <StateDot state={agent.state ? dotState(agent.state) : 'idle'} />
          <span className="factory-wi-cost__name">{agentTitle(t, agent)}</span>
          {time && <PartTime kind={time.kind} value={time.value} />}
          {usd === null
            ? <span className="factory-wi-cost__none">{t('workItemPage.cost.unavailable')}</span>
            : <>
              <span className="factory-wi-cost__usd">{dollars(usd)}</span>
              <span className="factory-wi-cost__share">{share === null ? '' : t('workItemPage.cost.share', { share })}</span>
            </>}
        </li>;
      })}
    </ul>
  </>;
}
