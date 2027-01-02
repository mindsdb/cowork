/*
 * The work item page's right panel: Description, Properties, Stages, Time and
 * cost, and Activity, each a card that folds from its caret (parts'
 * PanelCard). The Activity view leaves the Activity card out, since the
 * timeline fills the main column there. These are the Stages and the Time and
 * cost cards' bodies.
 */
import { useTranslation } from '../../../lib/i18n';
import { agentTitle, dollars } from '../agents/agentsLabels';
import { PartTime, StateDot } from '../parts';
import { clockTime, hoursAndMinutes, partsCountWords, stepWords, type Translate } from './inboxLabels';
import { agentChip, agentDot, type AgentChipState } from './agentControl';
import { stageWordKey } from './stageState';
import type { CostRow, CostSummary, StageCardRow } from './workItemView';

/* "Done", "Not started", or the current stage's step and state, as in "Code ·
   Needs you". While a split's parts run, their count takes the state's place:
   "Code · 1 of 2 parts done". */
export function StagesCard({ rows }: { rows: StageCardRow[] }) {
  const { t } = useTranslation('factoryInbox');
  if (!rows.length) return <p className="factory-wi-empty">{t('workItemPage.stages.none')}</p>;
  return <ul className="factory-wi-steps">
    {rows.map(row => <li key={row.agent} className="factory-wi-step" data-state={row.state}>
      <span className="factory-wi-step__mark" aria-hidden="true" />
      <span>{t('agents.' + row.agent)}</span>
      <span className="factory-wi-step__state">{[
        row.step && (row.label ?? t('steps.' + row.step, { defaultValue: stepWords(row.step) })),
        row.parts ? partsCountWords(t, row.parts) : t(stageWordKey(row.state, row.reply === true)),
      ].filter(Boolean).join(' · ')}</span>
    </li>)}
  </ul>;
}

/* An agent's span: "9:52 AM to now" while it runs or waits, "9:14 to
   9:52 AM" once it paused, stopped or ended, and its working time alone
   while it sits between turns. */
function span(t: Translate, { agent, workSeconds }: CostRow, chip: AgentChipState, locale: string): { kind: 'running' | 'done' | 'paused' | 'stopped' | 'failed' | 'worked'; value: string } | null {
  const from = agent.launched_at;
  const kind = agent.state === 'failed' ? 'failed' : chip === 'done' || chip === 'paused' ? chip : 'stopped';
  const runs = chip === 'working' || chip === 'pausing' || chip === 'needs_you';
  if (agent.group === 'idle' && !runs) return { kind: 'worked', value: hoursAndMinutes(t, workSeconds) };
  if (!from) return null;
  if (runs) {
    return { kind: 'running', value: t('workItemPage.cost.toNow', { from: clockTime(from, locale) }) };
  }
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

export function CostCard({ summary }: { summary: CostSummary }) {
  const { t, i18n } = useTranslation('factoryInbox');
  return <>
    <div className="factory-wi-cost__head">
      <span><i className="factory-wi-cost__key factory-wi-cost__key--work" aria-hidden="true" />{t('workItemPage.cost.work')}
        <b>{hoursAndMinutes(t, summary.workSeconds)}</b></span>
      <span><i className="factory-wi-cost__key factory-wi-cost__key--cost" aria-hidden="true" />{t('workItemPage.cost.cost')}
        <b>{t('workItemPage.cost.soFar', { cost: dollars(summary.usd) })}</b></span>
    </div>
    <ul className="factory-wi-cost__rows">
      {summary.rows.map(row => {
        const { agent, usd, share } = row;
        const chip = agentChip(agent, row.work);
        const time = span(t, row, chip, i18n.language);
        return <li key={agent.session_id} className="factory-wi-cost__row">
          <StateDot state={agentDot(chip, agent)} />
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
