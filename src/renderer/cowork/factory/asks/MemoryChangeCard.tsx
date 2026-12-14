import { useEffect, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { DecisionTray } from '../../code/DecisionTray';
import Button from '../../components/ui/Button';
import { FactoryReadFailed, readFactoryRoute } from '../factoryRead';
import { useNow } from '../inbox/useNow';
import type { AnswerAsk } from '../start/ProposalStart';
import { askRoute } from './askRoute';
import { repositoryName } from './repositoryName';
import './rule-card.css';
import { answerableNow, type FactoryAsk, type MemoryChange } from './types';

interface MemoryChangeCardProps {
  ask: FactoryAsk & { memory_change: MemoryChange };
  onAnswer: AnswerAsk;
  refresh: () => void;
  /** The tier keys of the repositories the page lists, such as Memories'
      sections. A repository's card names its owner too when another of these
      has the same name. */
  repositoryKeys?: readonly string[];
}

type AnswerError = 'changed' | 'unavailable' | 'pending' | 'revertFailed' | 'failed';

type DiffResult = { version: string; text: string } | { version: string; error: 'changed' | 'failed' };

/* The sidecar keeps each line's exact ending and names a changed one on its own
   line. CSS draws a lone carriage return as a space, so break every ending the
   sidecar splits on (Python's str.splitlines). */
// eslint-disable-next-line no-control-regex -- the file's own line endings are the subject here
const LINE_ENDING = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/g;
const shownDiff = (text: string) => text.replace(LINE_ENDING, '\n');

/** One sidecar ask, shared by the slot in Memories and the project's open work items. */
export function MemoryChangeCard({ ask, onAnswer, refresh, repositoryKeys }: MemoryChangeCardProps) {
  const { t, i18n } = useTranslation('factoryInbox');
  const now = useNow();
  const change = ask.memory_change;
  const version = change.external_version_id;
  const minutes = Math.max(0, Math.floor((now - Date.parse(change.changed_at ?? ask.opened_at)) / 60_000));
  const time = new Intl.RelativeTimeFormat(i18n.language, { style: 'short' }).format(-minutes, 'minute');
  const [expanded, setExpanded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [diff, setDiff] = useState<DiffResult | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<{ version: string; error: AnswerError } | null>(null);
  const currentDiff = diff?.version === version ? diff : null;
  const error = refusal?.version === version ? refusal.error : null;
  const diffError = currentDiff && 'error' in currentDiff ? currentDiff.error : null;
  const changed = error === 'changed' || diffError === 'changed';
  const disabled = !answerableNow(ask) || sending === version || changed
    || (expanded && !(currentDiff && 'text' in currentDiff));

  useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController();
    const path = askRoute(ask.ask_id, 'memory-change/diff');
    const query = new URLSearchParams({ external_version_id: version });
    const url = path + (path.includes('?') ? '&' : '?') + query;
    async function read() {
      try {
        const result = await readFactoryRoute(url, controller.signal);
        if (controller.signal.aborted) return;
        const body = result.kind === 'body' && result.body;
        if (!body || typeof body !== 'object' || !('external_version_id' in body) ||
          body.external_version_id !== version || !('diff' in body) || typeof body.diff !== 'string') {
          throw new Error('Unexpected memory diff');
        }
        setDiff({ version, text: body.diff });
      } catch (cause) {
        if (controller.signal.aborted) return;
        const stale = cause instanceof FactoryReadFailed && cause.message === '409';
        setDiff({ version, error: stale ? 'changed' : 'failed' });
        if (stale) {
          setRefusal({ version, error: 'changed' });
          refresh();
        }
      }
    }
    void read();
    return () => controller.abort();
  }, [ask.ask_id, version, expanded, attempt, refresh]);

  async function decide(decision: 'keep' | 'revert') {
    setSending(version);
    setRefusal(null);
    try {
      await onAnswer(ask.ask_id, { decision, external_version_id: version });
    } catch (cause) {
      let error: AnswerError = 'failed';
      if (cause instanceof Error && 'status' in cause && 'detail' in cause && cause.status === 409) {
        if (cause.detail === 'memory_change_updated' || cause.detail === null) error = 'changed';
        if (cause.detail === 'memory_publication_pending') error = 'pending';
        if (cause.detail === 'memory_slot_unavailable' || cause.detail === 'memory_slot_unreadable') error = 'unavailable';
      }
      if (decision === 'revert' && cause instanceof Error && 'detail' in cause &&
          cause.detail === 'memory_publication_failed') error = 'revertFailed';
      setRefusal({ version, error });
    } finally {
      setSending(null);
    }
  }

  /* A standard is named as one, never as a memory slot. A repository's facts
     file is its lessons, so the card names the repository rather than the slot. */
  const standard = change.scope === 'standards';
  const title = change.scope === 'repository'
    ? t('memoryChange.repositoryTitle', { name: change.repo ? repositoryName(change.repo, repositoryKeys ?? []) : '' })
    : t((standard ? 'memoryChange.standardTitle.' : 'memoryChange.title.') + change.slot);
  const slot = t((standard ? 'memoryChange.standard.' : 'memoryChange.slot.') + change.slot);
  const retryRevert = change.revert_pending === true || error === 'revertFailed';
  return <article className="factory-rule-card" aria-label={title}>
    <DecisionTray label={title} focusOnMount={false} actions={{
      leading: <Button size="sm" aria-expanded={expanded} onClick={() => {
        setExpanded(!expanded);
        setDiff(null);
      }}>{t(expanded ? 'memoryChange.hide' : 'memoryChange.see')}</Button>,
      // Keep stays open while a Revert waits: the sidecar takes it only if the restore never reached the file.
      secondary: retryRevert
        ? { label: t('memoryChange.keep'), disabled, onClick: () => void decide('keep') }
        : change.scope !== 'managed'
          ? { label: t('memoryChange.revert'), disabled, onClick: () => void decide('revert') } : null,
      primary: retryRevert
        ? { label: t('memoryChange.retryRevert'), disabled, onClick: () => void decide('revert') }
        : { label: t('memoryChange.keep'), disabled, onClick: () => void decide('keep') },
    }}>
      <div className="grid min-w-0 gap-2">
        <h3 className="m-0 text-sm font-semibold text-ink" title={change.repo ?? undefined}>{title}</h3>
        <p className="m-0 text-sm text-ink-2">{t('memoryChange.message.' + change.scope, {
          writer: change.suspected_writer || t('memoryChange.writer'),
          attribution: change.suspected_writer ? 'suspected' : 'unknown', time, slot,
        })}</p>
        {change.initial_snapshot && <p className="m-0 text-xs text-ink-3">{t('memoryChange.initialSnapshot')}</p>}
        {change.removed && <p className="m-0 text-xs text-ink-3">{t('memoryChange.removed')}</p>}
        {ask.refused_at && <p role="note" className="factory-ask__refusal">{t('asks.refused', { ns: 'factory' })}</p>}
        {changed && <p role="alert">{t('memoryChange.changed')}</p>}
        {retryRevert && <p role="status">{t('rules.publishPending')}</p>}
        {error === 'pending' && <p role="alert">{t(retryRevert ? 'memoryChange.revertReached' : 'memoryChange.pending')}</p>}
        {error === 'unavailable' && <p role="alert">{t('rules.slotUnreadable')}</p>}
        {error === 'failed' && !retryRevert && <p role="alert">{t('memoryChange.failed')}</p>}
        {expanded && !changed && (currentDiff && 'text' in currentDiff
          ? currentDiff.text === '' ? <p role="status">{t('memoryChange.noDifferences')}</p> : <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono text-xs">{shownDiff(currentDiff.text)}</pre>
          : diffError ? <p role="alert">{t('diff.loadError', { ns: 'factoryLibrary' })}{' '}
            <Button size="sm" onClick={() => { setDiff(null); setAttempt(n => n + 1); }}>{t('load.retry')}</Button></p>
            : <p role="status">{t('load.loading')}</p>)}
      </div>
    </DecisionTray>
  </article>;
}
