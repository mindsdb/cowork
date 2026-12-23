import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, CircleAlert, ExternalLink, FileText, LoaderCircle, Ticket } from 'lucide-react';
import type { FindingsSyncState, FindingsSyncTarget } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { SafeCodeExternalLink } from '../../code/SafeCodeExternalLink';
import Button from '../../components/ui/Button';
import { useNow } from '../inbox/useNow';
import { resolveFindingsSync, retryFindingsSync, setFindingsSyncConsent } from '../workItems';
import { MarkdownContent, type ReaderAnnotation } from '../../components/markdown/MarkdownContent';
import { lineChanges } from './threeWayMerge';
import { readRenderedSegments } from './anchorResolver';
import { offsetsToRange } from './traySelection';
import { LoadError } from './LoadError';
import { useVersionPair } from './useVersionList';
import { useVersionLabels } from './versionLabels';
import { problemValues } from './linearUpload';
import { findingsProblem, useFindingsSync } from './useFindingsSync';
import type { PageDetail } from './pages';
import './findings-sync.css';

export { useFindingsSync };

type Sync = ReturnType<typeof useFindingsSync>;

/** The location, sync state and external document link shared by both kinds of Linear document. */
export function LinearSyncIndicators({ label, documentUrl, status, reason, lastSync, children }: {
  label?: string; documentUrl?: string | null; status?: 'unavailable' | 'newer' | 'pending' | 'synced' | 'stopped';
  /** Why the sync failed, read out with the status. */
  reason?: string; lastSync?: string | null; children?: ReactNode;
}) {
  const { t } = useTranslation('factoryLibrary');
  const labels = useVersionLabels({ agent: null, writerSessionId: null });
  const now = useNow();
  const Glyph = status === 'unavailable' || status === 'newer' ? CircleAlert : status === 'pending' ? LoaderCircle
    : status === 'synced' ? Check : null;
  const tone = status === 'unavailable' ? 'failed' : status === 'newer' ? 'waiting' : status === 'pending' ? 'working'
    : status === 'synced' ? 'done' : undefined;
  return <>
    {label && <span className="library-findings-sync__chip"><Ticket size={12} />
      {t(documentUrl ? 'findingsSync.onLinear' : 'findingsSync.localTicket', { ticket: label })}</span>}
    {status && <span className="library-findings-sync__status" role="status" data-tone={tone}>{Glyph && <Glyph size={12} />}
      <span className="library-findings-sync__label">{t('findingsSync.' + status)}{status === 'synced' && lastSync
        && <> · {labels.at(lastSync, now)}</>}</span>
      {reason && <span className="library-linear-sync__reason">{reason}</span>}</span>}
    {children}
    {documentUrl && <SafeCodeExternalLink value={documentUrl} className="btn-link inline-flex items-center gap-1">
      {t('findingsSync.open')}<ExternalLink size={12} aria-hidden /></SafeCodeExternalLink>}
  </>;
}

export function FindingsSyncLine({ itemId, sync, editBase }: { itemId: string; sync: Sync; editBase?: number }) {
  const { t } = useTranslation('factoryLibrary');
  const [consentTarget, setConsentTarget] = useState<FindingsSyncTarget | null>(null);
  const { state, busy, run, failure } = sync;
  if (state?.state === 'local' && !failure) return <div className="library-findings-sync"><span className="library-findings-sync__chip">
    <FileText size={12} />{t('findingsSync.local')}</span></div>;

  const shown = state?.destination;
  const starts = state?.state === 'needs_consent' || state?.state === 'stopped';
  const problem = failure ?? (state?.state === 'unavailable' ? findingsProblem(state.error) : null);
  const newer = state?.state === 'conflict' || (editBase !== undefined && state?.common_version != null && editBase < state.common_version);
  const waiting = !state || state.state === 'pending' || busy;
  const statusKey = problem ? 'unavailable' : newer ? 'newer' : waiting ? 'pending' : 'synced';
  const retry = () => void run(() => retryFindingsSync(itemId));
  const consent = (enabled: boolean, destination: FindingsSyncTarget) => {
    setConsentTarget(null);
    void run(() => setFindingsSyncConsent(itemId, { enabled, destination }));
  };
  const confirming = consentTarget && shown && Object.keys(shown).every(key =>
    shown[key as keyof FindingsSyncTarget] === consentTarget[key as keyof FindingsSyncTarget]);
  return <div className="library-findings-sync">
    <LinearSyncIndicators label={shown?.ticket} documentUrl={state?.document_url} lastSync={state?.last_synced_at}
      status={!starts || problem ? statusKey : state?.state === 'stopped' ? 'stopped' : undefined} />
    {problem && <><span>{t(problem.key, problemValues(problem))}</span>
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

// Compare whole words and punctuation; character alignment can turn "429" versus "404" into
// a changed "4", even when the second sentence containing "404" is unchanged.
const WORD_OR_PUNCTUATION = /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*|[^\s]/gu;

function wordChanges(a: string, b: string) {
  const left = [...a.matchAll(WORD_OR_PUNCTUATION)];
  const right = [...b.matchAll(WORD_OR_PUNCTUATION)];
  function span(words: RegExpExecArray[], from: number, length: number, addedOrRemoved: boolean) {
    if (!length) return { start: 0, end: 0 };
    let to = from + length;
    // Prefer a whole inserted sentence to an equally valid diff that borrows its first word
    // from the following sentence ("A ... . A ..."). Both align exactly the same words.
    if (addedOrRemoved && from > 0 && words[from - 1][0] === words[to - 1][0]
      && (from === 1 || /^[.!?。！？]$/u.test(words[from - 2][0]))) {
      from--;
      to--;
    }
    return { start: words[from].index, end: words[to - 1].index + words[to - 1][0].length };
  }
  return lineChanges(left.map(word => word[0]), right.map(word => word[0])).map(change => ({
    left: span(left, change.baseStart, change.baseLength, !change.sideLength),
    right: span(right, change.sideStart, change.sideLength, !change.baseLength),
  }));
}

// Paint the rendered text ranges without touching the reader's links, comments or anchors.
function ClashColumns({ original, theirs, yours, label }: { original: ReactNode; theirs: string; yours: string; label: string }) {
  const { t } = useTranslation('factoryLibrary');
  const left = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!left.current || !right.current || typeof Highlight !== 'function' || !globalThis.CSS?.highlights) return;
    const a = readRenderedSegments(left.current);
    const b = readRenderedSegments(right.current);
    const changes = wordChanges(a.rendered.text, b.rendered.text);
    const painted: { name: string; range: Range }[] = [];
    for (const change of changes) {
      for (const [name, segments, offsets] of [
        ['library-findings-linear', a.segments, change.left],
        ['library-findings-local', b.segments, change.right],
      ] as const) {
        if (offsets.start === offsets.end) continue;
        const range = offsetsToRange(segments, offsets);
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
    <div role="group" aria-label={label} data-passage-controls="">
      <strong>{label}</strong>
      <div ref={right} className="library-findings-clash__body"><PassagePreview text={yours} /></div>
    </div>
  </div>;
}

/** Compare only the changed passages, using the exact two stored versions named in recovery. */
export function resolveFindingsClash(sync: Sync, itemId: string, action: 'apply' | 'discard') {
  const state = sync.state;
  if (!state?.destination || !state.common_version || !state.conflict_version) return;
  const body = { action, destination: state.destination, common_version: state.common_version, conflict_version: state.conflict_version };
  void sync.run(() => resolveFindingsSync(itemId, body));
}

type VersionClash = Pick<FindingsSyncState, 'state' | 'common_version' | 'conflict_version'> & { conflict_images?: boolean };

const EDIT_WORDS = { conflict: 'findingsSync.conflict', yours: 'findingsSync.yours', apply: 'findingsSync.apply', discard: 'findingsSync.discard' };
/* An edit in Linear alone can leave it open which links were the page's images, so these words name no edit made here. */
const IMAGE_WORDS = { conflict: 'linearUpload.imageConflict', yours: 'linearUpload.withImages', apply: 'linearUpload.showImages',
  discard: 'linearUpload.keepLinks' };

export function useLinearClash(pageId: string, state: VersionClash | null, busy: boolean, resolve: (action: 'apply' | 'discard') => void,
  reader?: PageDetail | null) {
  const { t } = useTranslation('factoryLibrary');
  const group = useId();
  const common = state?.common_version;
  const local = state?.conflict_version;
  const active = Boolean(state?.state === 'conflict' && common && local);
  const { pair, failed, retry } = useVersionPair(pageId, common ?? 0, local ?? 0, active);
  const passages = useMemo(() => {
    if (!pair) return [];
    const remote = pair[0].body_markdown.split(/\r\n?|\n/);
    const local = pair[1].body_markdown.split(/\r\n?|\n/);
    const changes = lineChanges(remote, local);
    // Line endings alone can differ while the two versions still require a decision.
    if (!changes.length) changes.push({ baseStart: 0, baseLength: remote.length, sideStart: 0, sideLength: local.length });
    return changes.map(change => ({
      from: change.baseStart + 1, to: change.baseStart + change.baseLength,
      theirs: remote.slice(change.baseStart, change.baseStart + change.baseLength).join('\n'),
      yours: local.slice(change.sideStart, change.sideStart + change.sideLength).join('\n'),
    }));
  }, [pair]);
  const words = state?.conflict_images ? IMAGE_WORDS : EDIT_WORDS;
  const annotations: ReaderAnnotation[] = [];
  let notice: ReactNode = null;
  if (!active) return { annotations, notice };
  if (!pair || pair[0].page_id !== pageId || pair[1].page_id !== pageId || pair[0].version !== common || pair[1].version !== local) {
    notice = failed || pair ? <LoadError retry={retry} message={t('diff.loadError')} /> : <span role="status">{t('diff.loading')}</span>;
    return { annotations, notice };
  }

  // The page and the immutable pair load separately. An older reader can have a
  // paragraph on exactly the same line, even when its contents are the local draft.
  const matches = reader === undefined || (reader?.page_id === pageId && reader.version === common
    && reader.body_markdown === pair[0].body_markdown);
  const multiple = passages.length > 1;
  const allEdits = multiple && !state?.conflict_images;
  const actions = <div className="library-findings-clash__actions" data-passage-controls="">
    <span role="alert">{matches ? t(words.conflict) : t('findingsSync.newer')}</span>
    {allEdits && <span>{t('findingsSync.allChanges', { count: passages.length })}</span>}
    <Button size="sm" disabled={busy || !matches} onClick={() => resolve('apply')}>
      {t(allEdits ? 'findingsSync.applyAll' : words.apply)}
    </Button>
    <Button size="sm" variant="subtle" disabled={busy || !matches} onClick={() => resolve('discard')}>
      {t(allEdits ? 'findingsSync.discardAll' : words.discard)}
    </Button>
  </div>;
  if (!matches || multiple) {
    // A single operation resolves the entire pair. Show the changes together and
    // put that choice after the final passage, including while the editor is open.
    const focus = (index: number) => document.getElementById(group + '-' + index)?.focus();
    notice = <div className="library-findings-clash__editor">
      {passages.map(({ theirs, yours }, index) => <section className="library-findings-clash" key={index}
        id={group + '-' + index} tabIndex={-1}>
        {multiple && <div className="flex gap-2">
          {index > 0 && <Button size="sm" variant="subtle" onClick={() => focus(index - 1)}>{t('findingsSync.previous')}</Button>}
          {index < passages.length - 1 && <Button size="sm" variant="subtle" onClick={() => focus(index + 1)}>{t('findingsSync.next')}</Button>}
        </div>}
        <ClashColumns original={null} theirs={theirs} yours={yours} label={t(words.yours)} />
      </section>)}
      {actions}
    </div>;
  } else {
    const { from, to, theirs, yours } = passages[0];
    annotations.push({ from, to, render: original => <section className="library-findings-clash">
      {actions}
      <ClashColumns original={original} theirs={theirs} yours={yours} label={t(words.yours)} />
    </section> });
  }
  return { annotations, notice };
}
