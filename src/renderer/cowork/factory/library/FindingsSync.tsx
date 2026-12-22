import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, CircleAlert, ExternalLink, FileText, LoaderCircle, Ticket } from 'lucide-react';
import type { FindingsSyncState, FindingsSyncTarget } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { SafeCodeExternalLink } from '../../code/SafeCodeExternalLink';
import Button from '../../components/ui/Button';
import { useNow } from '../inbox/useNow';
import { readFindingsSync, resolveFindingsSync, retryFindingsSync, setFindingsSyncConsent, WorkItemRequestError } from '../workItems';
import { MarkdownContent, type ReaderAnnotation } from '../../components/markdown/MarkdownContent';
import { lineChanges } from './threeWayMerge';
import { presentableDiff } from '@codemirror/merge';
import { readRenderedSegments } from './anchorResolver';
import { offsetsToRange } from './traySelection';
import { LIBRARY_DIFF_CONFIG } from './LibraryDiff';
import { LoadError } from './LoadError';
import { useVersionPair } from './useVersionList';
import { useVersionLabels } from './versionLabels';
import './findings-sync.css';

/** Only the stable shared page has sync controls. Returning to it checks the status afresh. */
export function useFindingsSync(itemId: string | null, pageId: string, head: number, visible: boolean, connected: boolean, ticketUrl?: string) {
  const [result, setResult] = useState<FindingsSyncState | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<'stale' | 'offline' | null>(null);
  const [refresh, setRefresh] = useState(0);
  const active = useRef(0);
  const opened = useRef<string | null>(null);
  useEffect(() => {
    const token = ++active.current;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    setBusy(false);
    if (!visible || !itemId) opened.current = null;
    if (itemId && visible) {
      const load = async () => {
        try {
          // A fresh visit checks Linear even when the local head still matches the last read.
          const firstRead = opened.current !== pageId;
          opened.current = pageId;
          const state = firstRead ? await retryFindingsSync(itemId) : await readFindingsSync(itemId, controller.signal);
          if (token !== active.current || state.page_id !== pageId) return;
          setResult(state);
          setFailure(null);
          if (state.state === 'pending') timer = setTimeout(load, 2000);
          if (state.state === 'unavailable') timer = setTimeout(load, 60_000);
        } catch {
          if (token === active.current) setFailure('offline');
        }
      };
      void load();
    }
    return () => { active.current++; controller.abort(); clearTimeout(timer); };
  }, [itemId, pageId, head, visible, connected, ticketUrl, refresh]);

  async function run(action: () => Promise<FindingsSyncState>) {
    if (!visible || !itemId || busy) return;
    const token = ++active.current;
    setBusy(true);
    setFailure(null);
    try {
      const state = await action();
      if (token === active.current && state.page_id === pageId) {
        setResult(state);
        if (state.state === 'pending') setRefresh(r => r + 1);
      }
    } catch (cause) {
      if (token === active.current) {
        setFailure(cause instanceof WorkItemRequestError && cause.status === 409 ? 'stale' : 'offline');
        // The target or one of the two versions may have changed since the button was drawn.
        try {
          const latest = await readFindingsSync(itemId);
          if (token === active.current && latest.page_id === pageId) setResult(latest);
        } catch { /* A later Retry reads it again. */ }
      }
    } finally {
      if (token === active.current) setBusy(false);
    }
  }
  return { state: itemId && result?.page_id === pageId ? result : null, failure, busy, run };
}

type Sync = ReturnType<typeof useFindingsSync>;

export function FindingsSyncLine({ itemId, sync, editBase }: { itemId: string; sync: Sync; editBase?: number }) {
  const { t } = useTranslation('factoryLibrary');
  const labels = useVersionLabels({ agent: null, writerSessionId: null });
  const now = useNow();
  const [consentTarget, setConsentTarget] = useState<FindingsSyncTarget | null>(null);
  const { state, busy, run, failure } = sync;
  if (state?.state === 'local' && !failure) return <div className="library-findings-sync"><span className="library-findings-sync__chip">
    <FileText size={12} />{t('findingsSync.local')}</span></div>;

  const shown = state?.destination;
  const starts = state?.state === 'needs_consent' || state?.state === 'stopped';
  const unavailable = state?.state === 'unavailable' || failure;
  const newer = editBase !== undefined && state?.common_version != null && editBase < state.common_version;
  const waiting = !state || state.state === 'pending' || busy;
  const Glyph = unavailable || newer ? CircleAlert : waiting ? LoaderCircle : Check;
  const tone = unavailable ? 'failed' : newer ? 'waiting' : waiting ? 'working' : 'done';
  const statusKey = unavailable ? 'unavailable' : newer ? 'newer' : waiting ? 'pending' : 'synced';
  const retry = () => void run(() => retryFindingsSync(itemId));
  const consent = (enabled: boolean, destination: FindingsSyncTarget) => {
    setConsentTarget(null);
    void run(() => setFindingsSyncConsent(itemId, { enabled, destination }));
  };
  const confirming = consentTarget && shown && Object.keys(shown).every(key =>
    shown[key as keyof FindingsSyncTarget] === consentTarget[key as keyof FindingsSyncTarget]);
  return <div className="library-findings-sync">
    {shown && <span className="library-findings-sync__chip"><Ticket size={12} />{t(
      state?.document_url ? 'findingsSync.onLinear' : 'findingsSync.localTicket', { ticket: shown.ticket },
    )}</span>}
    {(!starts || unavailable) && <span className="library-findings-sync__status" role="status" data-tone={tone}>
      <Glyph size={12} />{t('findingsSync.' + statusKey)}
      {!unavailable && !newer && !waiting && state?.last_synced_at && <> · {labels.at(state.last_synced_at, now)}</>}
    </span>}
    {state?.state === 'stopped' && <span role="status">{t('findingsSync.stopped')}</span>}
    {state?.document_url && <SafeCodeExternalLink value={state.document_url} className="library-props__link">
      {t('findingsSync.open')}<ExternalLink size={12} aria-hidden /></SafeCodeExternalLink>}
    {unavailable && <><span>{state?.error?.includes('connection') ? t('findingsSync.disconnected')
      : t('findingsSync.' + (failure ?? 'offline'))}</span>
      <Button size="sm" variant="subtle" disabled={busy} onClick={retry}>{t('findingsSync.retry')}</Button></>}
    {shown && (starts ? <>{confirming ? <div className="library-findings-sync__consent">
      <span>{t('findingsSync.consent', { ticket: shown.ticket, connection: shown.connection })}</span>
      <Button size="sm" disabled={busy} onClick={() => consent(true, shown)}>{t('findingsSync.allow')}</Button>
      <Button size="sm" variant="subtle" disabled={busy} onClick={() => consent(false, shown)}>{t('findingsSync.dismiss')}</Button>
    </div> : <Button size="sm" variant="subtle" disabled={busy} onClick={() => setConsentTarget(shown)}>
      {t('findingsSync.start')}</Button>}</>
      : <Button size="sm" variant="subtle" disabled={busy} onClick={() => consent(false, shown)}>{t('findingsSync.stop')}</Button>)}
  </div>;
}

// Secondary material has no Library addresses or live controls of its own.
const skipPreviewImage = () => null;
function PassagePreview({ text }: { text: string }) {
  return <MarkdownContent text={text} enableForms={false} enableCharts={false} asWritten loadImage={skipPreviewImage} />;
}

// Use the same word boundaries as the Library diff and map them to the rendered Markdown,
// so highlighting preserves the reader's links, comments and selection anchors.
function ClashColumns({ original, theirs, yours }: { original: ReactNode; theirs: string; yours: string }) {
  const { t } = useTranslation('factoryLibrary');
  const left = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!left.current || !right.current || typeof Highlight !== 'function' || !globalThis.CSS?.highlights) return;
    const a = readRenderedSegments(left.current);
    const b = readRenderedSegments(right.current);
    const changes = presentableDiff(a.rendered.text, b.rendered.text, LIBRARY_DIFF_CONFIG);
    const painted: { name: string; range: Range }[] = [];
    for (const change of changes) {
      for (const [name, segments, from, to] of [
        ['library-findings-linear', a.segments, change.fromA, change.toA],
        ['library-findings-local', b.segments, change.fromB, change.toB],
      ] as const) {
        if (from === to) continue;
        const range = offsetsToRange(segments, { start: from, end: to });
        if (!range) continue;
        const highlight = CSS.highlights.get(name) ?? new Highlight();
        highlight.add(range);
        CSS.highlights.set(name, highlight);
        painted.push({ name, range });
      }
    }
    return () => {
      for (const { name, range } of painted) {
        const highlight = CSS.highlights.get(name);
        highlight?.delete(range);
        if (!highlight?.size) CSS.highlights.delete(name);
      }
    };
  }, [original, theirs, yours]);

  return <div className="library-findings-clash__columns">
    <div role="group" aria-label={t('findingsSync.theirs')} data-passage-controls={original == null ? '' : undefined}>
      <strong data-passage-controls="">{t('findingsSync.theirs')}</strong>
      <div ref={left} className="library-findings-clash__body">
        {original ?? <PassagePreview text={theirs} />}
      </div>
    </div>
    <div role="group" aria-label={t('findingsSync.yours')} data-passage-controls="">
      <strong>{t('findingsSync.yours')}</strong>
      <div ref={right} className="library-findings-clash__body"><PassagePreview text={yours} /></div>
    </div>
  </div>;
}

/** Compare only the changed passages, using the exact two stored versions named in recovery. */
export function useFindingsClash(sync: Sync, itemId: string | null, pageId: string) {
  const { t } = useTranslation('factoryLibrary');
  const state = sync.state;
  const common = state?.common_version;
  const local = state?.conflict_version;
  const active = Boolean(itemId && state?.state === 'conflict' && common && local);
  const { pair, failed, retry } = useVersionPair(pageId, common ?? 0, local ?? 0, active);
  const passages = useMemo(() => {
    if (!pair) return [];
    const remote = pair[0].body_markdown.split(/\r?\n/);
    const local = pair[1].body_markdown.split(/\r?\n/);
    const changes = lineChanges(remote, local);
    // Line endings alone can differ while the two versions still require a decision.
    if (!changes.length) changes.push({ baseStart: 0, baseLength: remote.length, sideStart: 0, sideLength: local.length });
    return changes.map(change => ({
      from: change.baseStart + 1, to: change.baseStart + change.baseLength,
      theirs: remote.slice(change.baseStart, change.baseStart + change.baseLength).join('\n'),
      yours: local.slice(change.sideStart, change.sideStart + change.sideLength).join('\n'),
    }));
  }, [pair]);
  const annotations: ReaderAnnotation[] = [];
  let notice: ReactNode = null;
  if (!active || !itemId || !state?.destination || !common || !local) return { annotations, notice };
  if (!pair) {
    notice = failed ? <LoadError retry={retry} message={t('diff.loadError')} /> : <span role="status">{t('diff.loading')}</span>;
    return { annotations, notice };
  }

  const destination = state.destination;
  const resolve = (action: 'apply' | 'discard') => sync.run(() => resolveFindingsSync(itemId, {
    action, destination, common_version: common, conflict_version: local,
  }));
  for (const [index, { from, to, theirs, yours }] of passages.entries()) {
    annotations.push({
      from, to,
      render: original => <section className="library-findings-clash">
        {index === 0 && <div className="library-findings-clash__actions" data-passage-controls="">
          <span role="alert">{t('findingsSync.conflict')}</span>
          <Button size="sm" disabled={sync.busy} onClick={() => resolve('apply')}>{t('findingsSync.apply')}</Button>
          <Button size="sm" variant="subtle" disabled={sync.busy} onClick={() => resolve('discard')}>{t('findingsSync.discard')}</Button>
        </div>}
        <ClashColumns original={original} theirs={theirs} yours={yours} />
      </section>,
    });
  }
  return { annotations, notice };
}
