import { useEffect, useId, useReducer, useRef, useState } from 'react';
import { Check, Folder, Image, Paperclip, Search, Ticket } from 'lucide-react';
import type { LinearTarget, UploadPreview } from '../../../../shared/library-linear';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import Modal, { ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import { pageLinearApi, problemValues, UploadRefusal, uploadProblem, type UploadProblem } from './linearUpload';
import type { PageSummary } from './pages';
import './linear-upload.css';

/* The problems another try in this dialog can't settle. */
const NO_RETRY: ReadonlySet<string> = new Set(['linearUpload.findings', 'linearUpload.connectionAmbiguous',
  'linearUpload.teamMissing', 'linearUpload.teamUnknown']);

/** Only Confirm publishes. Search and Preview belong to the current selection and
 * are cancelled when it changes. A refused confirmation requires a fresh preview. */
export function UploadLinearDialog({ page, onClose, onLinked }: {
  page: PageSummary; onClose: () => void; onLinked: () => void;
}) {
  const { t } = useTranslation('factoryLibrary');
  const id = useId();
  const [query, setQuery] = useState('');
  const [targets, setTargets] = useState<LinearTarget[] | null>(null);
  const [selected, setSelected] = useState<LinearTarget | null>(null);
  const [preview, setPreview] = useState<UploadPreview | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<UploadProblem | null>(null);
  const [attempt, refresh] = useReducer(n => n + 1, 0);
  const [busy, setBusy] = useState(false);
  const searchField = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const afterLink = useRef(onLinked);
  useEffect(() => { afterLink.current = onLinked; }, [onLinked]);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    const ctl = new AbortController();
    pageLinearApi.status(page.page_id, ctl.signal).then(state => {
      if (ctl.signal.aborted) return;
      if (state.destination && state.state !== 'needs_consent' && state.state !== 'local' && state.state !== 'stopped') afterLink.current();
      else {
        // A stopped page opens on its earlier destination, and an approval that stopped before its first upload on the
        // one it named.
        if (state.destination) setSelected(picked => picked ?? state.destination);
        setReady(true);
      }
    }).catch(reason => { if (!ctl.signal.aborted) setError(uploadProblem(reason, 'dialog')); });
    return () => ctl.abort();
  }, [page.page_id, attempt]);
  useEffect(() => {
    if (!ready) return;
    const ctl = new AbortController();
    const timer = window.setTimeout(() => {
      pageLinearApi.targets(page.page_id, query, ctl.signal).then(data => {
        if (!ctl.signal.aborted) setTargets(data.targets);
      }).catch(reason => { if (!ctl.signal.aborted) setError(uploadProblem(reason, 'dialog')); });
    }, 180);
    return () => { clearTimeout(timer); ctl.abort(); };
  }, [page.page_id, query, ready, attempt]);
  useEffect(() => {
    if (!selected || !ready) return;
    const ctl = new AbortController();
    pageLinearApi.preview(page.page_id, selected, ctl.signal).then(value => {
      if (ctl.signal.aborted) return;
      if (value.page_id !== page.page_id || value.destination.kind !== selected.kind || value.destination.id !== selected.id) {
        throw new UploadRefusal('destination_changed');
      }
      setPreview(value);
    }).catch(reason => { if (!ctl.signal.aborted) setError(uploadProblem(reason, 'dialog')); });
    return () => ctl.abort();
  }, [page.page_id, selected, ready, attempt]);

  function search(value: string) {
    setQuery(value); setTargets(null); setSelected(null); setPreview(null); setError(null);
    // The search waits for the page's status, so a failed status read runs again.
    if (error && !ready) refresh();
  }
  function select(choice: LinearTarget) {
    if (selected?.id === choice.id && selected.kind === choice.kind) return;
    setSelected(choice); setPreview(null); setError(null);
  }
  function retry() {
    setError(null); setPreview(null); setReady(false); refresh();
  }
  async function upload() {
    if (!preview || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      const result = await pageLinearApi.confirm(preview);
      if (!alive.current) return;
      if (result.page_id !== page.page_id || result.destination?.id !== preview.destination.id
        || result.destination.kind !== preview.destination.kind || result.state === 'local'
        || result.state === 'needs_consent' || result.state === 'stopped') {
        throw new UploadRefusal('preview_changed');
      }
      // The upload runs after the approval. The reader shows its progress, and a delivery that needs a retry.
      afterLink.current();
    } catch (reason) {
      if (alive.current) {
        setPreview(null); setError(uploadProblem(reason, 'dialog'));
      }
    } finally {
      submitting.current = false;
      if (alive.current) setBusy(false);
    }
  }
  return <Modal open onClose={onClose} dismissible={!busy} labelledBy={id} width="min(560px, 92vw)" initialFocus={searchField}>
    <ModalHeader id={id} title={t('linearUpload.title')} onClose={onClose} />
    <ModalBody><div className="library-linear-dialog">
      <strong>{page.title}</strong>
      <small className="library-linear-path">{page.path}</small>
      <label htmlFor={id + '-q'}>{t('linearUpload.search')}</label>
      <Input ref={searchField} id={id + '-q'} maxLength={256} value={query} disabled={busy} onChange={search} leading={<Search size={14} />} />
      <div className="library-linear-targets" role="group" aria-label={t('linearUpload.search')}>
        {targets?.map(target => {
          const picked = selected?.id === target.id && selected.kind === target.kind;
          const Glyph = picked ? Check : target.kind === 'issue' ? Ticket : Folder;
          return <button type="button" key={target.kind + target.id} aria-pressed={picked} disabled={busy}
            onClick={() => select(target)}>
            <Glyph size={14} /><span>{target.label}</span><small>{t(target.kind === 'issue' ? 'linearUpload.ticket' : 'linearUpload.project')}
              {target.status && ' · ' + target.status}</small>
          </button>;
        })}
        {ready && !error && (targets === null || targets.length === 0) &&
          <small role="status">{t(targets === null ? 'loading' : 'linearUpload.noResults')}</small>}
      </div>
      {preview && <>
        <strong className="library-linear-label">{t('linearUpload.preview')}</strong>
        <dl className="library-linear-preview">
          <dt>{t('linearUpload.page')}</dt><dd><Paperclip />{preview.title}</dd>
          <dt>{t('linearUpload.images')}</dt><dd><Image />{preview.image_count} <small>{preview.image_names.join(', ')}</small></dd>
          <dt>{t('linearUpload.to')}</dt><dd><Ticket />{preview.destination.label} <small>· {t(preview.destination.kind === 'issue'
            ? 'linearUpload.onTicket' : 'linearUpload.onProject')}</small></dd>
        </dl>
        {preview.hidden_comments > 0 &&
          <small className="library-linear-consent">{t('linearUpload.comments', { count: preview.hidden_comments })}</small>}
        <small className="library-linear-consent">{t('linearUpload.consent')}</small>
      </>}
      {selected && !preview && !error && <small role="status">{t('loading')}</small>}
      {error && <div role="alert">{t(error.key, problemValues(error))} {!NO_RETRY.has(error.key) && <Button size="xs" onClick={retry}>{t('retry')}</Button>}</div>}
    </div></ModalBody>
    <ModalFooter>
      <Button variant="subtle" disabled={busy} onClick={onClose}>{t('archived.cancel')}</Button>
      <Button variant="primary" disabled={busy || !preview || !!error} onClick={() => void upload()}>{t('linearUpload.upload')}</Button>
    </ModalFooter>
  </Modal>;
}
