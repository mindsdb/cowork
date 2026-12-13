/*
 * The Load card on the coordinator's page (R6-Coordinator-Load): the agents
 * running and those waiting on the user, by countActiveAgents's rule, then a
 * line per harness whose name opens the Agents list filtered to it, then the
 * memory pressure desktop main reads, with a three-step meter. The card
 * counts agents only, so the coordinator and idle or stopped agents never
 * count.
 */
import { ArrowRight } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import type { MemoryLevel } from '../../../../shared/factory-contract';
import { agentsLoad, type HarnessLoad } from '../agents/agentsModel';
import { harnessLabel } from '../agents/agentsLabels';
import type { AgentHarness, InboxAgent } from '../inbox/inboxModel';
import { cn } from '../../lib/cn';

type Translate = (key: string, vars?: Record<string, unknown>) => string;

const MEMORY_STEPS: Readonly<Record<MemoryLevel, number>> = { normal: 1, warning: 2, critical: 3 };

/* A harness line's words after its name: "2 running, both waiting on you". */
export function harnessLine(t: Translate, line: HarnessLoad): string {
  if (line.running === 0) return t('coordinatorPage.load.none');
  if (line.waiting === 0) return t('coordinatorPage.load.running', { count: line.running });
  if (line.waiting < line.running) return t('coordinatorPage.load.someWaiting', { count: line.running, waiting: line.waiting });
  if (line.running === 1) return t('coordinatorPage.load.oneWaiting');
  if (line.running === 2) return t('coordinatorPage.load.bothWaiting');
  return t('coordinatorPage.load.allWaiting', { count: line.running });
}

export interface LoadCardProps {
  rows: readonly InboxAgent[];
  memory: MemoryLevel | null;
  /* Opens the Agents list with its Harness filter set to this harness. */
  onOpenHarness: (harness: AgentHarness) => void;
}

export function LoadCard({ rows, memory, onOpenHarness }: LoadCardProps) {
  const { t } = useTranslation('factory');
  const { t: agents } = useTranslation('factoryAgents');
  const load = agentsLoad(rows);
  return <section className="factory-card" aria-label={t('coordinatorPage.load.title')}>
    <h2 className="factory-card__title">{t('coordinatorPage.load.title')}</h2>
    <p className="factory-load__head">
      <b>{t('coordinatorPage.load.headline', { count: load.running })}</b>
      {load.waiting > 0 && <span className="factory-load__waiting">
        <i aria-hidden="true" />{t('coordinatorPage.load.waiting', { count: load.waiting })}
      </span>}
    </p>
    <ul className="factory-load__lines">
      {load.harnesses.map(line => {
        const name = harnessLabel(agents, line.harness);
        const words = harnessLine(t, line);
        return <li key={line.harness}>
          <button type="button" className="factory-load__line" onClick={() => onOpenHarness(line.harness)}
            aria-label={t('coordinatorPage.load.openHarness', { harness: name, line: words })}>
            <span className="factory-load__text" aria-hidden="true">
              <b>{name}:</b>{' '}
              <span className={cn(line.running === 0 && 'factory-load__none', line.waiting > 0 && 'factory-load__needs-you')}>{words}</span>
            </span>
            <ArrowRight aria-hidden="true" size={12} />
          </button>
        </li>;
      })}
    </ul>
    {memory && <p className="factory-load__memory">
      <span>{t('coordinatorPage.load.memory', { level: agents('memoryPressure.' + memory) })}</span>
      <span className="factory-load__meter" aria-hidden="true">
        {[1, 2, 3].map(step => <i key={step} className={cn(step <= MEMORY_STEPS[memory] && 'factory-load__step--filled')} />)}
      </span>
    </p>}
  </section>;
}
