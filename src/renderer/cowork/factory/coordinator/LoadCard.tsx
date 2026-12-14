/*
 * The Load card on the coordinator's page (R6-Coordinator-Load): the agents
 * running and those waiting on the user, by countActiveAgents's rule, then a
 * line per harness whose name opens the Agents list filtered to it, then the
 * memory pressure desktop main reads, with a three-step meter, and a muted
 * line that says what counts. The card counts agents only, so the
 * coordinator and idle or stopped agents never count.
 */
import { useState, type ReactNode } from 'react';
import { ArrowRight, ChevronDown } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import type { MemoryLevel } from '../../../../shared/factory-contract';
import { agentsLoad, type HarnessLoad } from '../agents/agentsModel';
import { harnessLabel } from '../agents/agentsLabels';
import type { AgentHarness, InboxAgent } from '../inbox/inboxModel';
import { cn } from '../../lib/cn';

type Translate = (key: string, vars?: Record<string, unknown>) => string;

const MEMORY_STEPS: Readonly<Record<MemoryLevel, number>> = { normal: 1, warning: 2, critical: 3 };

/* A harness line's words after its name, in two parts: what runs, "2
   running", and who of those waits on the user, "both waiting on you", or
   null when none does. The board draws the second part in the warning tone. */
export interface HarnessWords {
  running: string;
  waiting: string | null;
}

export function harnessLine(t: Translate, line: HarnessLoad): HarnessWords {
  if (line.running === 0) return { running: t('coordinatorPage.load.none'), waiting: null };
  const running = t('coordinatorPage.load.running', { count: line.running });
  if (line.waiting === 0) return { running, waiting: null };
  const waiting = line.waiting < line.running ? t('coordinatorPage.load.waitingSome', { waiting: line.waiting })
    : line.running === 1 ? t('coordinatorPage.load.waitingOne')
      : line.running === 2 ? t('coordinatorPage.load.waitingBoth') : t('coordinatorPage.load.waitingAll');
  return { running, waiting };
}

const MARK = '\u0000';

/* The line's words as one sentence, for its link's name. */
function lineText(t: Translate, words: HarnessWords): string {
  return words.waiting === null ? words.running : t('coordinatorPage.load.withWaiting', { running: words.running, waiting: words.waiting });
}

/* The line's words drawn, with the waiting part in its tone, in the order
   and with the joint the locale's sentence gives. */
function LineWords({ t, words }: { t: Translate; words: HarnessWords }) {
  if (words.waiting === null) return <>{words.running}</>;
  /* The sentence with a mark for each part: "\0r\0, \0w\0" splits to
     ["", "r", ", ", "w", ""], each odd piece naming a part. */
  const pieces = t('coordinatorPage.load.withWaiting', { running: `${MARK}r${MARK}`, waiting: `${MARK}w${MARK}` }).split(MARK);
  return <>{pieces.map((piece, at) => at % 2 === 0 ? piece
    : piece === 'r' ? <span key={at}>{words.running}</span>
      : <span key={at} className="factory-load__needs-you">{words.waiting}</span>)}</>;
}

/* A right-panel card whose heading folds its body, as the boards draw Load
   and Properties. */
export function FoldCard({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  return <section className="factory-card" aria-label={title}>
    <h2 className="factory-card__title">
      <button type="button" aria-expanded={open} onClick={() => setOpen(shown => !shown)}>
        <ChevronDown aria-hidden="true" size={13} className="factory-card__chevron" />{title}
      </button>
    </h2>
    {open && children}
  </section>;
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
  return <FoldCard title={t('coordinatorPage.load.title')}>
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
            aria-label={t('coordinatorPage.load.openHarness', { harness: name, line: lineText(t, words) })}>
            <span className="factory-load__text" aria-hidden="true">
              <span className="factory-load__harness">{name}:</span>{' '}
              <span className={cn(line.running === 0 && 'factory-load__none')}><LineWords t={t} words={words} /></span>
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
    <p className="factory-load__note">{t('coordinatorPage.load.note')}</p>
  </FoldCard>;
}
