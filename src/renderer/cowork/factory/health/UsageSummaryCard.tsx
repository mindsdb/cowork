/*
 * Factory health's usage summary card: one click saves a .zip of counts and
 * cost lines for every day the laptop has records for. The sidecar builds the
 * file on a read-only GET, and the window saves the bytes through
 * downloadBlob, so Electron's save prompt offers the file's name and the
 * person picks the folder. Nothing here uploads the file.
 */
import { useEffect, useId, useRef, useState } from 'react';

import Button from '../../components/ui/Button';
import { downloadBlob } from '../../lib/browserDownload';
import { useTranslation } from '../../../lib/i18n';
import { fetchUsageSummary, usageSummaryFileName, type WindowVersions } from './usageSummary';

/* `missing` is a sidecar that predates the export, and `unavailable` a shell
   that can't save files, such as the mobile one. */
type ExportState = 'idle' | 'exporting' | 'failed' | 'missing' | 'unavailable';

export function UsageSummaryCard({ connected, versions }: { connected: boolean; versions: WindowVersions }) {
  const { t } = useTranslation('factory');
  const titleId = useId();
  const [state, setState] = useState<ExportState>('idle');
  const inFlight = useRef<AbortController | null>(null);

  /* A dropped connection ends an export in flight, which saves nothing and
     settles back to idle; the card says it waits, and the person exports
     again once Cowork is back. */
  useEffect(() => {
    if (!connected) inFlight.current?.abort();
  }, [connected]);

  useEffect(() => () => inFlight.current?.abort(), []);

  const exportFile = async () => {
    if (!connected || inFlight.current) return;
    const request = new AbortController();
    inFlight.current = request;
    setState('exporting');
    try {
      const read = await fetchUsageSummary(versions, request.signal);
      if (request.signal.aborted) {
        setState('idle');
        return;
      }
      if (read.kind === 'missing') {
        setState('missing');
        return;
      }
      setState(downloadBlob(read.blob, usageSummaryFileName(new Date())) ? 'idle' : 'unavailable');
    } catch {
      setState(request.signal.aborted ? 'idle' : 'failed');
    } finally {
      if (inFlight.current === request) inFlight.current = null;
    }
  };

  let note: { text: string; role: 'status' | 'alert' } | null = null;
  if (!connected) note = { text: t('health.export.waits'), role: 'status' };
  else if (state === 'exporting') note = { text: t('health.export.exporting'), role: 'status' };
  else if (state === 'failed') note = { text: t('health.export.failed'), role: 'alert' };
  else if (state === 'missing') note = { text: t('health.export.missing'), role: 'status' };
  else if (state === 'unavailable') note = { text: t('health.export.unavailable'), role: 'status' };

  return (
    <section aria-labelledby={titleId} className="rounded-card border border-solid border-line bg-surface px-[18px] py-0.5">
      <h3 id={titleId} className="font-body text-base font-semibold text-ink mb-0.5 mt-3.5">{t('health.export.heading')}</h3>
      <div className="grid grid-cols-[minmax(0,1fr)_340px] items-center py-[13px] font-body">
        <div className="min-w-0">
          <h4 className="m-0 text-[13.5px] font-semibold text-ink">{t('health.export.title')}</h4>
          <p className="m-0 mt-0.5 text-[12.5px] text-ink-3">{t('health.export.line')}</p>
        </div>
        <div className="flex justify-end">
          <Button onClick={exportFile} disabled={!connected || state === 'exporting'}>{t('health.export.button')}</Button>
        </div>
      </div>
      {note ? (
        <p
          role={note.role}
          className={`font-body text-xs m-0 mb-2.5 ${note.role === 'alert' ? 'text-danger' : 'text-ink-3'}`}
        >
          {note.text}
        </p>
      ) : null}
    </section>
  );
}
