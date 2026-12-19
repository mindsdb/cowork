/*
 * Factory health's usage summary card: one click saves a .zip of counts and
 * cost lines for every day the laptop has records for. The sidecar builds the
 * file on a read-only GET, and the window saves the bytes through
 * downloadBlob, so Electron's save prompt offers the file's name and the
 * person picks the folder. Nothing here uploads the file.
 */
import { useEffect, useState } from 'react';

import Button from '../../components/ui/Button';
import { contentDispositionFilename, downloadBlob } from '../../lib/browserDownload';
import { useTranslation } from '../../../lib/i18n';
import { useFactorySignedOut } from '../account/useFactoryAccount';
import { Card } from './Card';
import { fetchUsageSummary, usageSummaryFileName, type WindowVersions } from './usageSummary';

/* How long an unreached export keeps its click. SERVER_STATE reaches the
   window within moments of the sidecar going away, so a drop that `connected`
   reports later than this is no longer the export's. */
export const UNREACHED_GRACE_MS = 5_000;

/* `exporting` holds the click's versions and time until the export ends.
   `unreached` is an export whose GET got no answer, such as when the
   sidecar went away mid-export. It shows as failed at once and keeps the
   click for UNREACHED_GRACE_MS, so a dropped connection that `connected`
   reports in that time sends it back to `exporting`. After that it turns
   `failed`, and a later reconnect runs nothing.
   `missing` is a sidecar that predates the export, and `unavailable` a
   shell that can't save files, such as the mobile one. */
type ExportState =
  | { kind: 'idle' | 'failed' | 'missing' | 'unavailable' }
  | { kind: 'exporting' | 'unreached'; versions: WindowVersions; clickedAt: Date };

/** `versions` is null while the window still reads them, and the button
 * stays off until it has them. While Factory is signed out and Cowork's
 * service answers (useFactorySignedOut), the button is off and the line asks
 * the user to sign in; a refusal while it is signed in is a failed export. */
export function UsageSummaryCard({ connected, versions }: { connected: boolean; versions: WindowVersions | null }) {
  const { t } = useTranslation('factory');
  const [state, setState] = useState<ExportState>({ kind: 'idle' });
  const signedOut = useFactorySignedOut();

  /* The GET's fetch can see a dropped connection before `connected` turns
     false. When it turns false within the grace, an unreached export waits
     again, so the GET effect below runs it once Cowork reconnects. While
     `connected` stays true, the failure shows. The state follows the prop
     during render, React's pattern for state that follows a prop. */
  if (!connected && state.kind === 'unreached') setState({ ...state, kind: 'exporting' });

  /* An unreached export that `connected` never reports as dropped turns
     failed once the grace passes, so a reconnect much later doesn't open the
     save prompt without a click. */
  useEffect(() => {
    if (!connected || state.kind !== 'unreached') return undefined;
    const timer = setTimeout(() => setState({ kind: 'failed' }), UNREACHED_GRACE_MS);
    return () => clearTimeout(timer);
  }, [connected, state.kind]);

  /* The GET runs while an export waits and Cowork is connected. When
     `connected` turns false first, the cleanup aborts the GET, which saves
     nothing, and the export keeps waiting, so it runs again once Cowork
     reconnects. */
  useEffect(() => {
    if (!connected || state.kind !== 'exporting') return undefined;
    const controller = new AbortController();
    const { versions: sent, clickedAt } = state;
    fetchUsageSummary(sent, controller.signal).then((read) => {
      if (controller.signal.aborted) return;
      if (read.kind === 'missing') {
        setState({ kind: 'missing' });
        return;
      }
      /* The sidecar names the file for the date it built it on. Without
         that name, the date of the click stands in, not the date the answer
         arrives. */
      const name = contentDispositionFilename(read.body.disposition, usageSummaryFileName(clickedAt));
      setState({ kind: downloadBlob(read.body.blob, name) ? 'idle' : 'unavailable' });
    }, (error: unknown) => {
      if (controller.signal.aborted) return;
      /* fetch, and the read of the answer's bytes, reject with a TypeError
         when the connection fails. A refusal rejects with FactoryReadFailed,
         and the read's own timeout with an AbortError, so both stay failed
         across a reconnect. */
      if (error instanceof TypeError) setState({ kind: 'unreached', versions: sent, clickedAt });
      else setState({ kind: 'failed' });
    });
    return () => controller.abort();
  }, [connected, state]);

  const exportFile = () => {
    if (connected && versions && !signedOut && state.kind !== 'exporting') setState({ kind: 'exporting', versions, clickedAt: new Date() });
  };

  /* One status line stays mounted and changes its text, so a screen reader
     announces each change; a failure takes an alert of its own. */
  let status = '';
  if (signedOut) status = t('health.export.signedOut');
  else if (!connected) status = t('health.export.waits');
  else if (state.kind === 'exporting') status = t('health.export.exporting');
  else if (state.kind === 'missing') status = t('health.export.missing');
  else if (state.kind === 'unavailable') status = t('health.export.unavailable');
  const failed = connected && !signedOut && (state.kind === 'failed' || state.kind === 'unreached');

  return (
    <Card title={t('health.export.heading')}>
      <div className="grid grid-cols-[minmax(0,1fr)_340px] items-center py-[13px] font-body">
        <div className="min-w-0">
          <h4 className="m-0 text-[13.5px] font-semibold text-ink">{t('health.export.title')}</h4>
          <p className="m-0 mt-0.5 text-[12.5px] text-ink-3">{t('health.export.line')}</p>
        </div>
        <div className="flex justify-end">
          <Button onClick={exportFile} disabled={!connected || !versions || signedOut || state.kind === 'exporting'}>{t('health.export.button')}</Button>
        </div>
      </div>
      <p role="status" className={`font-body text-xs text-ink-3 m-0${status ? ' mb-2.5' : ''}`}>{status}</p>
      {failed ? <p role="alert" className="font-body text-xs text-danger m-0 mb-2.5">{t('health.export.failed')}</p> : null}
    </Card>
  );
}
