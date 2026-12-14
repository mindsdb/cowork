import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import type { StartCatalog } from '../start/StartPicks';
import type { OpenLibraryTab } from '../library/LibraryPage';
import { FactoryAskCard } from './FactoryAskCard';
import { askProjectionKey, type FactoryAsk } from './types';
import type { AnswerHistory } from './useAnswerHistory';

export interface AnswerHistoryListProps extends StartCatalog {
  history: AnswerHistory;
  /** The heading: "Your answers to Start work", or the work item's. */
  title: string;
  /** Names each row's agent, on a work item's History where several agents asked. */
  agentName?: (ask: FactoryAsk) => string | undefined;
  onOpenPage?: OpenLibraryTab;
}

/* History answers nothing: its rows' Details show each ask read-only, so
   the answer and Terminal handlers are never called. */
const answerNothing = async () => undefined;
const openNothing = () => undefined;

/** History: each closed ask and your answer, newest first, as
 * RT2-After-Fold-v4 draws it. Show more loads older answers. */
export function AnswerHistoryList({ history, title, agentName, onOpenPage, models, modelMeta }: AnswerHistoryListProps) {
  const { t } = useTranslation('factory');
  const { answers, status, more, loadingMore, moreFailed, showMore, retry } = history;
  /* A work item's History names each row's agent before its kind, so the kind column widens. */
  return <section className={agentName ? 'factory-answers factory-answers--agents' : 'factory-answers'} aria-label={title}>
    <h2 className="factory-answers__head">{title}<span>{t('history.order')}</span></h2>
    {/* The asks this window saw close still list under a failed read. */}
    {status === 'failed' && <p className="factory-answers__status" role="alert">{t('history.failed')}
      <Button size="sm" onClick={retry}>{t('history.retry')}</Button></p>}
    {answers.length === 0
      ? status === 'loading' ? <p className="factory-answers__status" aria-busy="true">{t('history.loading')}</p>
        : status === 'ready' && <p className="factory-answers__status">{t('history.empty')}</p>
      : <div className="factory-answers__list" role="list">
        {answers.map(ask => <FactoryAskCard key={askProjectionKey(ask)} layout="history" ask={ask} agent={agentName?.(ask)}
          onAnswer={answerNothing} onOpenTerminal={openNothing} inAgentView announce={false} onOpenPage={onOpenPage} models={models} modelMeta={modelMeta} />)}
      </div>}
    {/* A Show more that failed says so above it, and Try again asks for the same page. */}
    {more && moreFailed && <p className="factory-answers__status" role="alert">{t('history.failed')}
      <Button size="sm" onClick={showMore}>{t('history.retry')}</Button></p>}
    {more && <div className="factory-answers__more">
      <Button size="sm" variant="subtle" disabled={loadingMore} onClick={showMore}>{t('history.showMore')}</Button>
    </div>}
  </section>;
}
