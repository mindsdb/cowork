import { useCallback, useEffect, useState } from 'react';
import { ENGINE_RECORDS_DELETED } from '../../../../shared/factory-contract';
import {
  WORKTREE_UNREACHABLE, type WorktreeAuthority, type WorktreeCall, type WorktreeCallRefused, type WorktreeOpening, type WorktreePreview,
} from '../../../../shared/factory-worktree';
import { factoryLaunch } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';

/* The first wait between reads, and the longest one. */
const FIRST_READ_MS = 2_000;
const LONGEST_READ_MS = 15_000;

/* Ask again after the previous read completes. A holder can go idle while the
   user stays on the ask, with no focus change or new ask event. The wait
   doubles while the answer stays the same and starts over when it changes.
   A refusal holds until the key changes or refresh() asks again. */
function useWorktreeRead<T>(key: string | null, read: () => Promise<WorktreeCall<T>>) {
  const [snapshot, setSnapshot] = useState<{ key: string; call: WorktreeCall<T> } | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (key === null) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    let wait = FIRST_READ_MS;
    let last: string | null = null;
    async function update() {
      let call: WorktreeCall<T> = WORKTREE_UNREACHABLE;
      try { call = await read(); } catch { /* A disconnected sidecar cannot confirm the holder. */ }
      if (!alive || key === null) return;
      setSnapshot({ key, call });
      if (call.kind === 'refused') return;
      const seen = JSON.stringify(call);
      wait = seen === last ? Math.min(wait * 2, LONGEST_READ_MS) : FIRST_READ_MS;
      last = seen;
      timer = setTimeout(() => { void update(); }, wait);
    }
    void update();
    return () => { alive = false; clearTimeout(timer); };
  }, [key, read, revision]);
  return { call: snapshot?.key === key ? snapshot.call : undefined, refresh: () => setRevision(v => v + 1) };
}

export function useWorktreePreview(opening: WorktreeOpening | null) {
  const askId = opening?.ask_id, seq = opening?.opened_seq, item = opening?.work_item_id, role = opening?.flow_agent, part = opening?.part_label;
  const read = useCallback((): Promise<WorktreeCall<WorktreePreview>> => askId && seq && item && role
    ? factoryLaunch.previewWorktree({ ask_id: askId, opened_seq: seq, work_item_id: item, flow_agent: role, ...(part && { part_label: part }) })
    : Promise.resolve(WORKTREE_UNREACHABLE), [askId, seq, item, role, part]);
  return useWorktreeRead(opening ? JSON.stringify([askId, seq, item, role, part]) : null, read);
}

/* The i18n key under worktree.refused for each refusal the sidecar or
   desktop main gives. */
const REFUSAL_KEYS: Readonly<Record<string, string>> = {
  worktree_held: 'held',
  holder_changed: 'changed',
  opening_changed: 'changed',
  worktree_not_acquired: 'notAcquired',
  worktree_not_available: 'unavailable',
  work_item_not_found: 'unavailable',
  session_not_found: 'unavailable',
  worktree_not_found: 'unavailable',
  checkout_failed: 'checkout',
  base_branch_missing: 'checkout',
  branch_taken: 'checkout',
  no_repository_selected: 'noRepository',
  no_remote_repository: 'noRemote',
};

export function useRefusalText() {
  const { t } = useTranslation('factory');
  return (refusal: WorktreeCallRefused) => t(`worktree.refused.${REFUSAL_KEYS[refusal.error] ?? 'other'}`, { agent: refusal.detail ?? '' });
}

export function WorktreeCheck({ call }: { call: WorktreeCall<WorktreePreview> | undefined }) {
  const { t, i18n } = useTranslation('factory');
  const refusalText = useRefusalText();
  if (call === undefined) return null;
  if (call.kind === 'unreachable') return <p className="factory-launch-checks__check" data-level="warning" role="status">{t('worktree.checkFailed')}</p>;
  if (call.kind === 'refused') return <p className="factory-launch-checks__check" data-level="refusal" role="alert">{refusalText(call)}</p>;
  const preview = call.value;
  const list = new Intl.ListFormat(i18n.language, { type: 'conjunction' });
  const ports = Object.entries(preview.ports).map(([name, port]) => `${name} ${port}`);
  const holder = preview.held_by && (preview.holder_busy ? 'worktree.busy' : preview.holder_background ? 'worktree.background' : 'worktree.idle');
  return <div className="factory-launch-checks [overflow-wrap:anywhere]" aria-live="polite">
    {ports.length > 0 && <p className="factory-launch-checks__check">{t('worktree.ports', { ports: list.format(ports) })}</p>}
    {holder && <p className="factory-launch-checks__check" data-level={preview.holder_busy ? 'warning' : undefined}>{t(holder, { agent: preview.held_by })}</p>}
    {preview.uncommitted.map(({ repo, paths, more }) => <p key={repo} className="factory-launch-checks__check">
      {t('worktree.uncommitted', { repo, files: list.format(more > 0 ? [...paths, t('worktree.moreFiles', { count: more })] : paths) })}
    </p>)}
  </div>;
}

export function useWorktreeAuthority(sessionId: string | null) {
  const read = useCallback((): Promise<WorktreeCall<WorktreeAuthority>> => sessionId
    ? factoryLaunch.worktreeAuthority(sessionId) : Promise.resolve(WORKTREE_UNREACHABLE), [sessionId]);
  return useWorktreeRead<WorktreeAuthority>(sessionId, read);
}

/* What a writer's page says while it may not use its branch's folder, with
   Resume to take the folder back. While Cowork can't answer, the keys the
   user types wait in desktop main and reach the agent once it answers. The
   sidecar refuses Resume for a Codex · MindsHub agent whose records were
   deleted (WORKTREE_RECORDS_DELETED), and the page then says what the
   agent's Chat says for a refused send. */
export function ReclaimWorktree({ sessionId, name, call, refresh }: {
  sessionId: string; name: string; call: WorktreeCall<WorktreeAuthority> | undefined; refresh: () => void;
}) {
  const { t } = useTranslation('factory');
  const { t: agents } = useTranslation('factoryAgents');
  const folderRefusalText = useRefusalText();
  const refusalText = (refusal: WorktreeCallRefused) => refusal.error === ENGINE_RECORDS_DELETED
    ? agents('chat.recordsDeleted', { name }) : folderRefusalText(refusal);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<WorktreeCallRefused | 'unreachable' | null>(null);
  if (call === undefined || (call.kind === 'ok' && call.value.authorized)) return null;
  if (call.kind === 'unreachable') return <p role="status">{t('worktree.reconnecting')}</p>;
  if (call.kind === 'refused') return <p role="alert">{refusalText(call)}</p>;
  const state = call.value;
  return <div>
    <p role="status">{state.held_by ? t(state.holder_busy ? 'worktree.resumeBusy' : 'worktree.resumeHolder', { agent: state.held_by })
      : t('worktree.resumeNeeded')}</p>
    <Button size="sm" disabled={pending || state.holder_busy} onClick={async () => {
      setPending(true);
      try {
        const result = await factoryLaunch.reacquireWorktree(sessionId, state.holder_session_id);
        setFailed(result.kind === 'ok' ? null : result.kind === 'refused' ? result : 'unreachable');
      } catch { setFailed('unreachable'); }
      finally { setPending(false); refresh(); }
    }}>{t('worktree.resume')}</Button>
    {failed && <p role="alert">{failed === 'unreachable' ? t('worktree.resumeFailed') : refusalText(failed)}</p>}
  </div>;
}
