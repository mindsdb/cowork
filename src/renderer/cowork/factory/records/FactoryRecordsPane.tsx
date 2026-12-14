/*
 * Settings › Factory › Records. Delete all records… asks desktop main to have
 * the sidecar delete every agent's records in the store it serves now, and
 * main then marks the account's other stores on this Mac, each of which
 * deletes its records at its next start. Until then the pane lists each store
 * that still holds them, from the list main reports, refreshed when the pane
 * opens and after every Delete all: by its organization's name where it can,
 * and in one line each for the stores of organizations the person left and
 * the stores it can't name, saying when Delete all couldn't mark a store.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import './FactoryRecordsPane.css';
import type { FactoryRecordsBridge, FactoryRecordsDeleteResult, FactoryRecordsPending } from '../../../../shared/factory-records';
import type { Translate } from '../../../../shared/i18n/translate';
import { organizationLabel, type MindsOrg } from '../../../../shared/minds-orgs';
import { sharedTranslator, useTranslation } from '../../../lib/i18n';
import { host } from '../../../platform/host';
import { ConfirmModal } from '../../components/ConfirmModal';
import Ico from '../../components/Icons';
import Button from '../../components/ui/Button';
import { useMindsOrgs } from '../../hooks/useMindsOrgs';
import { announceRecordsDelete } from './recordsDeletes';

type Bridge = Pick<FactoryRecordsBridge, 'deleteAll' | 'pending'>;

/* One line of the pending list: an organization the window can name, by its
   id and printed name, and whether Delete all marked its store; the one line
   that stands for every store of an organization the person left; or the one
   line that stands for every other store it can't name, and whether Delete
   all marked each of them. Two organizations can print the same name, so the
   id keys the line. */
export type PendingRecordsLine =
  | { readonly kind: 'named'; readonly id: string; readonly name: string; readonly marked: boolean }
  | { readonly kind: 'not-served-again' }
  | { readonly kind: 'unnamed'; readonly marked: boolean };

/**
 * The pending list's lines, in the order main reports the stores. An id names
 * a line when it is one of the person's organizations and organizationLabel
 * gives it a name. A store no process serves again collapses into one line,
 * since the person left its organization. A store with no id (an unclaimed
 * root or a quarantine bucket), an id the person's list doesn't hold, and an
 * organization with no name all collapse into one unnamed line at the end.
 * Neither of those lines names an organization or says when the records go.
 * The unnamed line asks for another Delete all when any of its stores is
 * unmarked, since nothing deletes that store's records until one marks it.
 *
 * Args: `t` translates the `app` namespace, as organizationLabel documents.
 */
export function pendingRecordsLines(
  pending: FactoryRecordsPending,
  orgs: readonly MindsOrg[],
  t: Translate,
): PendingRecordsLine[] {
  const named = new Map<string, PendingRecordsLine>();
  let notServedAgain = false;
  let unnamed = false;
  let unnamedUnmarked = false;
  for (const store of pending.stores) {
    const name = store.orgId === null ? null : organizationLabel(orgs.find((org) => org.id === store.orgId), t);
    if (store.state === 'not-served-again') notServedAgain = true;
    else if (store.orgId !== null && name && !named.has(store.orgId)) {
      named.set(store.orgId, { kind: 'named', id: store.orgId, name, marked: store.state === 'marked' });
    } else if (store.orgId === null || !name) {
      unnamed = true;
      if (store.state === 'unmarked') unnamedUnmarked = true;
    }
  }
  const lines = [...named.values()];
  if (notServedAgain) lines.push({ kind: 'not-served-again' });
  if (unnamed) lines.push({ kind: 'unnamed', marked: !unnamedUnmarked });
  return lines;
}

function pendingRecordsLineKey(line: PendingRecordsLine): string {
  return line.kind === 'named' ? 'named:' + line.id : line.kind;
}

function pendingRecordsLineText(line: PendingRecordsLine, t: Translate): string {
  if (line.kind === 'named') {
    return t(line.marked ? 'records.pending.named' : 'records.pending.namedUnmarked', { organization: line.name });
  }
  if (line.kind === 'not-served-again') return t('records.pending.notServedAgain');
  return t(line.marked ? 'records.pending.unnamed' : 'records.pending.unnamedUnmarked');
}

interface FactoryRecordsPaneProps {
  bridge?: Bridge | null;
  /* The person's organizations (useMindsOrgs), which name the pending list,
     or null until their read is in. The list waits for them, so a store of
     the person's own organization isn't left unnamed in between. */
  orgs: readonly MindsOrg[] | null;
}

export function FactoryRecordsPane({ bridge = host.factoryRecords, orgs }: FactoryRecordsPaneProps) {
  const { t } = useTranslation('factory');
  const titleId = useId();
  const [pending, setPending] = useState<FactoryRecordsPending>({ stores: [] });
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const sending = useRef(false);
  const reads = useRef(0);

  /* A read that answers after a newer one started is dropped, a bridge
     change included. A read that fails keeps the list the pane last showed:
     main answers it from the folders on this Mac and refuses only a frame
     that isn't the main window's own, so a failure says nothing about the
     stores. */
  const readPending = useCallback(() => {
    if (!bridge) return;
    const request = ++reads.current;
    bridge.pending().then((next) => {
      if (reads.current === request) setPending(next);
    }, () => {});
  }, [bridge]);

  useEffect(() => {
    readPending();
  }, [readPending]);

  /* Runs once per click, however fast the clicks come. Any answer but ok, and
     a refused call, leaves the confirm open with the failure line. Either way
     the list is read again, since main may have marked some stores, and every
     open agent's Chat reads its history again (records/recordsDeletes.ts).
     The served store's delete committed on ok and on `incomplete`, which
     fails a step after that commit, and only then did main drop the unsent
     Chat text. */
  async function deleteAll() {
    if (!bridge || sending.current) return;
    sending.current = true;
    setBusy(true);
    setFailed(false);
    let result: FactoryRecordsDeleteResult | null;
    try {
      result = await bridge.deleteAll();
    } catch {
      result = null;
    }
    const ok = result?.ok === true;
    announceRecordsDelete({ kind: 'all', committed: ok || (result?.ok === false && result.failure === 'incomplete') });
    sending.current = false;
    setBusy(false);
    if (ok) setConfirming(false);
    else setFailed(true);
    readPending();
  }

  function close() {
    if (sending.current) return;
    setConfirming(false);
    setFailed(false);
  }

  const lines = orgs ? pendingRecordsLines(pending, orgs, sharedTranslator('app')) : [];
  const helpId = titleId + '-delete-help';

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3.5">
      <div>
        <h2 id={titleId} className="font-body text-[22px] font-semibold text-ink m-0">{t('records.title')}</h2>
        <p className="m-0 mt-1.5 text-[13px] text-ink-3">{t('records.lead')}</p>
      </div>
      <div role="group" aria-labelledby={titleId + '-mac'} className="rounded-card border border-solid border-line bg-surface px-[18px] py-0.5">
        <h3 id={titleId + '-mac'} className="mb-0.5 mt-3.5 text-base font-semibold text-ink">{t('records.onThisMac')}</h3>
        {/* The board's settings row: the text in the first column and the
            button in a 340px column at the end. The stores that still hold
            records are listed under the row's text, each after a clock. */}
        <div className="factory-records__row grid grid-cols-[1fr_340px] items-center border-0 border-b border-solid border-surface-2 py-[13px] last:border-0">
          <div className="min-w-0">
            <div className="text-[13.5px] font-semibold text-ink">{t('records.deleteAll.title')}</div>
            <p id={helpId} className="m-0 mt-0.5 text-sm text-ink-3">{t('records.deleteAll.text')}</p>
            {/* The live region stays rendered while it is empty, so a screen
                reader announces the lines that land in it. */}
            <div role="status" className={'flex flex-col gap-1' + (lines.length > 0 ? ' mt-2' : '')}>
              {lines.map((line) => (
                <p key={pendingRecordsLineKey(line)} className="m-0 flex items-start gap-2 text-sm text-ink-3">
                  {/* The board's clock is 13px; Cowork's icon scale (ui/Icon.tsx) draws it at 14. */}
                  <span aria-hidden className="mt-px inline-flex shrink-0">{Ico.clock(14)}</span>
                  <span>{pendingRecordsLineText(line, t)}</span>
                </p>
              ))}
            </div>
          </div>
          <div className="flex justify-end">
            <Button variant="danger" size="sm" className="factory-records__delete shrink-0" aria-describedby={helpId} disabled={!bridge}
              onClick={() => { setFailed(false); setConfirming(true); }}>
              {t('records.deleteAll.button')}
            </Button>
          </div>
        </div>
      </div>
      <ConfirmModal open={confirming} title={t('records.confirm.title')} message={t('records.confirm.body')}
        note={t('records.confirm.note')} confirmLabel={t('records.confirm.confirm')} destructive busy={busy}
        busyLabel={t('records.confirm.deleting')}
        error={failed ? t('records.failed') : undefined} onClose={close} onConfirm={deleteAll} />
    </section>
  );
}

interface FactoryRecordsSettingsProps {
  /* useAccountUser's result, which keys the organization read. */
  accountUser: { sub?: string | null } | null | undefined;
  /* The signed-in account and organization; a change remounts the pane, so
     one account's list never shows under another's. */
  accountKey?: string | null;
}

/* The pane as Settings mounts it, with the person's organizations once their
   read for this identity is in (useMindsOrgs' `subject`). Until then the list
   waits, and that covers the account token while it still loads: main may
   already report the person's own organization, which an empty list of
   organizations would leave unnamed. A read whose membership listing failed
   still holds the organization the token names, and useMindsOrgs retries it.
   Signed out, main reports no stores (pendingRecords in
   src/main/factory/records-delete.ts), so the list has nothing to show. */
export function FactoryRecordsSettings({ accountUser, accountKey }: FactoryRecordsSettingsProps) {
  const { orgs, subject } = useMindsOrgs(accountUser);
  const sub = accountUser?.sub ?? null;
  const orgsRead = sub !== null && subject === sub;
  return <FactoryRecordsPane key={accountKey} orgs={orgsRead ? orgs : null} />;
}
