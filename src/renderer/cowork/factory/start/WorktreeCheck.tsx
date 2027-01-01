import { useCallback, useEffect, useState } from 'react';
import { Info } from 'lucide-react';
import { ENGINE_RECORDS_DELETED, isWorktreesFolderUnavailable } from '../../../../shared/factory-contract';
import {
  WORKTREE_UNREACHABLE, type WorktreeAuthority, type WorktreeCall, type WorktreeCallRefused, type WorktreeHolder, type WorktreeOpening,
  type WorktreePreview,
} from '../../../../shared/factory-worktree';
import { factoryLaunch } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { EndAgentConfirm } from '../agents/EndAgentConfirm';
import { holderNames } from '../agents/agentNames';
import { agentTitle } from '../agents/agentsLabels';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import '../launch/launch-checks.css';
import './permission-line.css';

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
  const background = opening?.take_background;
  const read = useCallback((): Promise<WorktreeCall<WorktreePreview>> => askId && seq && item && role
    ? factoryLaunch.previewWorktree({ ask_id: askId, opened_seq: seq, work_item_id: item, flow_agent: role, ...(part && { part_label: part }),
      ...(background && { take_background: background }) })
    : Promise.resolve(WORKTREE_UNREACHABLE), [askId, seq, item, role, part, background]);
  return useWorktreeRead(opening ? JSON.stringify([askId, seq, item, role, part, background]) : null, read);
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

/* A worktree_held refusal's detail is the holders' session names (held_by,
   as reacquireWorktree in desktop main's launch-client.ts passes it). */
export function useRefusalText() {
  const { t } = useTranslation('factory');
  const snapshot = useInboxSnapshot();
  return (refusal: WorktreeCallRefused) => isWorktreesFolderUnavailable(refusal.error)
    ? t(`worktreesFolder.${refusal.error}`) : t(`worktree.refused.${REFUSAL_KEYS[refusal.error] ?? 'other'}`, {
      agent: refusal.error === 'worktree_held' && refusal.detail ? holderNames(t, snapshot, refusal.detail) : refusal.detail ?? '',
    });
}

/* A busy holder that never turns idle on its own: the one holder is a Codex
   tab whose turns Cowork can't see, so only its end frees the folder. */
function endsOnlyByEndAgent(holder: WorktreeHolder): holder is WorktreeHolder & { holder_session_id: string } {
  return holder.holder_busy && holder.holder_reason === 'holder_codex_terminal' && holder.holder_session_id !== null;
}

/* End agent on that holder, beside the line that names it, with End agent's
   own confirm. The confirm names the holder by its kind when the Inbox's
   snapshot lists it, else by its handle. */
export function EndHolder({ holder, onEnded }: { holder: Pick<WorktreeHolder, 'held_by'> & { holder_session_id: string }; onEnded: () => void }) {
  const { t } = useTranslation('factoryAgents');
  const snapshot = useInboxSnapshot();
  const [open, setOpen] = useState(false);
  const row = snapshot?.sessions.find(session => session.session_id === holder.holder_session_id);
  const handle = row?.name ?? holder.held_by ?? '';
  return <>
    <Button variant="link" className="factory-launch-checks__action" onClick={() => setOpen(true)}>{t('end.confirm')}</Button>
    {open && <EndAgentConfirm sessionId={holder.holder_session_id} name={row ? agentTitle(t, row) : handle} handle={handle}
      onClose={() => setOpen(false)} onEnded={onEnded} />}
  </>;
}

/* `agent`: the agent this Start starts, as the card names it. `onHolderEnded`
   reads the folder again after End agent on its holder. `busyLine` says what
   the Start does behind a busy holder in place of asking to wait for it, and
   null leaves the holder to the queue's own line (QueueLine). */
export function WorktreeCheck({ call, agent, busyLine, onHolderEnded }: {
  call: WorktreeCall<WorktreePreview> | undefined; agent: string; busyLine?: string | null; onHolderEnded: () => void;
}) {
  const { t, i18n } = useTranslation('factory');
  const refusalText = useRefusalText();
  const snapshot = useInboxSnapshot();
  if (call === undefined) return null;
  if (call.kind === 'unreachable') return <p className="factory-launch-checks__check" data-level="warning" role="status">{t('worktree.checkFailed')}</p>;
  if (call.kind === 'refused') return <p className="factory-launch-checks__check" data-level="refusal" role="alert">{refusalText(call)}</p>;
  const preview = call.value;
  const list = new Intl.ListFormat(i18n.language, { type: 'conjunction' });
  const ports = Object.entries(preview.ports).map(([name, port]) => `${name} ${port}`);
  /* Each port in code, as D-NextMore-AskFirst draws the line. */
  const [before, after] = t('worktree.ports', { ports: '\u0001' }).split('\u0001');
  const portWords = list.formatToParts(ports).map((part, index) => part.type === 'element' ? <code key={index}>{part.value}</code> : part.value);
  const heldBy = preview.held_by && holderNames(t, snapshot, preview.held_by);
  const holder = preview.held_by && (preview.holder_busy ? 'worktree.busy' : preview.holder_background ? 'worktree.background' : 'worktree.idle');
  return <div className="factory-launch-checks [overflow-wrap:anywhere]" aria-live="polite">
    {ports.length > 0 && <p className="factory-launch-checks__check factory-permission__row">
      <Info className="factory-permission__icon" aria-hidden="true" size={14} />
      <span className="factory-permission__text">{before}{portWords}{after}</span>
    </p>}
    {preview.holder_busy && busyLine !== undefined ? busyLine && <p className="factory-launch-checks__check">{busyLine}</p>
      : endsOnlyByEndAgent(preview) ? <p className="factory-launch-checks__check" data-level="warning">
      {t('worktree.codexHolder', { holder: heldBy, agent })}
      <EndHolder holder={preview} onEnded={onHolderEnded} />
    </p> : holder && <p className="factory-launch-checks__check" data-level={preview.holder_busy ? 'warning' : undefined}>
      {t(holder, { agent: heldBy })}</p>}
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
  const snapshot = useInboxSnapshot();
  const refusalText = (refusal: WorktreeCallRefused) => refusal.error === ENGINE_RECORDS_DELETED
    ? agents('chat.recordsDeleted', { name }) : folderRefusalText(refusal);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<WorktreeCallRefused | 'unreachable' | null>(null);
  if (call === undefined || (call.kind === 'ok' && call.value.authorized)) return null;
  if (call.kind === 'unreachable') return <p role="status">{t('worktree.reconnecting')}</p>;
  if (call.kind === 'refused') return <p role="alert">{refusalText(call)}</p>;
  const state = call.value;
  const heldBy = state.held_by && holderNames(t, snapshot, state.held_by);
  if (endsOnlyByEndAgent(state)) return <p>
    <span role="status">{t('worktree.resumeCodexHolder', { holder: heldBy })}</span>
    <EndHolder holder={state} onEnded={refresh} />
  </p>;
  return <div>
    <p role="status">{heldBy ? t(state.holder_busy ? 'worktree.resumeBusy' : 'worktree.resumeHolder', { agent: heldBy })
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
