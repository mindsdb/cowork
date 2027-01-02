import { useEffect, useId, useRef } from 'react';
import type { BranchCompareError } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { Radio, RadioGroup } from '../../components/ui/RadioGroup';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import { agentNamesTogether } from '../agents/agentNames';
import { closeCheckAskLine, slot, withSlots } from '../asks/askHeading';
import { holdsAgent, isAntonApproval } from '../asks/types';
import { LostFiles } from '../subSessions/LostFiles';
import type { Translate } from './inboxLabels';
import type { InboxSnapshot } from './inboxModel';
import type { LifecycleOperation } from './workItemLifecycleJournal';
import type { CheckedAgent, CheckedAsk, CloseCheck } from './workItemLifecycle';

export type StopChoice = 'stop' | 'keep';
export function initialChoice(agent: CheckedAgent): StopChoice {
  return agent.stop_capability === 'graceful' && agent.launch_seq !== null ? 'stop' : 'keep';
}

/* The open asks the dialog lists on their own. The ask an agent waits on is
   that agent's "needs you" line, so the two count as one thing. Any other ask
   of a listed agent keeps its own line, such as a question on a page it wrote,
   which holds no agent (holdsAgent). */
function looseAsks({ open_asks, running_agents }: CloseCheck, snapshot: InboxSnapshot | null): CheckedAsk[] {
  const waiting = running_agents.filter(agent => agent.doing === 'needs_you');
  return open_asks.filter(ask => {
    const agent = waiting.find(row => row.session_id === ask.session_id && row.work_item_id === ask.work_item_id);
    const open = snapshot?.open_asks.find(row => row.ask_id === ask.ask_id);
    return !agent || !!open && !holdsAgent(open, agent.session_id);
  });
}

function agentLine(t: Translate, agent: CheckedAgent, name: string): string {
  return t(agent.doing === 'needs_you' ? 'lifecycle.needsYou' : 'lifecycle.running', { name });
}

/* What the dialog shows: the open asks and running agents, then the local
   changes and the files its sessions lose, then, from the changes' Discard…,
   the confirm that deletes the unpushed branches. Only Delete on that confirm
   sends keep_branches false. */
export type CloseDialogView = 'checks' | 'changes' | 'delete';

export interface CloseDialogState {
  operation: LifecycleOperation;
  check: CloseCheck;
  view: CloseDialogView;
  changed: boolean;
  choices: Record<string, StopChoice>;
}

const COMPARE_REASONS = {
  remote_unreachable: 'lifecycle.branches.unreachable',
  fetch_failed: 'lifecycle.branches.fetchFailed',
} as const satisfies Record<BranchCompareError, string>;

/* `live` is false while the Inbox's stream is down: Proceed waits until
   Cowork reconnects, and the dialog says so. */
export function WorkItemCloseDialog({ state, busy, live, snapshot, titleOf, choose, show, cancel, proceed }: {
  state: CloseDialogState; busy: boolean; live: boolean; snapshot: InboxSnapshot | null; titleOf: (id: string) => string;
  choose: (id: string, choice: StopChoice) => void; show: (view: CloseDialogView) => void; cancel: () => void; proceed: () => void;
}) {
  const { t } = useTranslation('factoryInbox');
  const titleId = useId();
  const cancelButton = useRef<HTMLButtonElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const { operation: { action, ids }, view, check, changed, choices } = state;
  const ordinaryClose = state.operation.close_handoff && !check.open_asks.length;
  const proceedLabel = action === 'drop' ? 'lifecycle.dropAnyway' : ordinaryClose ? 'keys.close' : 'lifecycle.closeAnyway';
  const openAsks = looseAsks(check, snapshot);
  const openCount = openAsks.length + check.running_agents.length;
  const unavailable = check.unavailable.length > 0;
  const missing = check.missing_checkouts;
  const branches = check.unpushed_branches;
  /* The changes name unpushed branches, so the dialog asks whether to keep them. */
  const keeping = view === 'changes' && branches.length > 0;
  const deleting = view === 'delete' && branches.length > 0;
  const changes = view === 'changes';
  /* Keep is the default: the changes' Keep and the delete confirm's Back take
     focus as their view opens, so Enter never deletes. */
  const focused = keeping ? keepButton : deleting ? backButton : cancelButton;
  useEffect(() => {
    if (keeping) keepButton.current?.focus();
    else if (deleting) backButton.current?.focus();
  }, [keeping, deleting]);

  const title = deleting ? t('lifecycle.branches.deleteTitle', { count: branches.length })
    : keeping ? t('lifecycle.branches.title', { count: branches.length })
      : changes ? t('lifecycle.changesTitle') : ids.length === 1
        ? t(action === 'done' ? 'lifecycle.closeTitle' : 'lifecycle.dropTitle', { title: titleOf(ids[0]) })
        : t(action === 'done' ? 'lifecycle.closeMany' : 'lifecycle.dropMany', { count: ids.length });
  return <Modal open size="sm" width="min(500px, 92vw)" labelledBy={titleId} onClose={cancel} dismissible={!busy} initialFocus={focused}>
    <ModalHeader id={titleId} title={title} />
    <ModalBody>
      <div className="grid gap-3 break-words text-[13.5px] text-ink">
        {changed && <Alert role="status">{t('lifecycle.changed')}</Alert>}
        {!live && <Alert role="status">{t(action === 'done' ? 'lifecycle.closeWaits' : 'lifecycle.dropWaits')}</Alert>}
        {deleting ? <>
          {branches.map(row => <p key={JSON.stringify([row.work_item_id, row.repo, row.branch])} className="m-0">
            {withSlots(t('lifecycle.branches.deletes', { count: row.commits, branch: slot('branch'), repo: row.repo }),
              { branch: <code>{row.branch}</code> })}
          </p>)}
          <p className="m-0">{t('lifecycle.branches.cannotUndo')}</p>
          {branches.some(row => row.compare_error !== null) && <p className="m-0">{t('lifecycle.branches.onlyCopy')}</p>}
        </> : <>
          {unavailable && <Alert role="alert" variant="warning">
            {t('lifecycle.checkFailed')}
            <ul className="mt-1 mb-0 grid list-disc gap-1 ps-5">
              {check.unavailable.map((row, index) => <li key={index}>
                {ids.length > 1 && <strong>{titleOf(row.work_item_id)} · </strong>}{row.reason}
              </li>)}
            </ul>
          </Alert>}
          {missing.length > 0 && <Alert role="alert" variant="warning">
            {t('lifecycle.missing.lead', { count: missing.length })}
            <ul className="mt-1 mb-0 grid list-disc gap-1 ps-5">
              {missing.map(row => <li key={JSON.stringify([row.work_item_id, row.repo, row.branch])} className="[overflow-wrap:anywhere]">
                {ids.length > 1 && <strong>{titleOf(row.work_item_id)} · </strong>}<strong>{row.repo}</strong> · <code>{row.branch}</code>
                <span className="block">{row.path === null ? t('lifecycle.missing.noPath')
                  : withSlots(t('lifecycle.missing.path', { path: slot('path') }), { path: <code>{row.path}</code> })}</span>
                {row.folder !== null && <span className="block">
                  {withSlots(t('lifecycle.missing.folder', { folder: slot('folder') }), { folder: <code>{row.folder}</code> })}
                </span>}
              </li>)}
            </ul>
          </Alert>}
          {!changes && openCount > 0 && <p className="m-0">
            {t('lifecycle.openCount', { count: openCount })}
          </p>}
          {keeping ? <p className="m-0">
            {t(action === 'done' ? 'lifecycle.branches.closeLead' : 'lifecycle.branches.dropLead', { count: branches.length })}
          </p> : changes && check.uncommitted_files.length > 0 && <p className="m-0">{t('lifecycle.changesHelp')}</p>}
          {ids.map(id => {
            const asks = openAsks.filter(row => row.work_item_id === id);
            const agents = check.running_agents.filter(row => row.work_item_id === id);
            const names = agentNamesTogether(t, snapshot, agents.map(agent => ({ sessionId: agent.session_id, name: agent.name })));
            const files = check.uncommitted_files.filter(row => row.work_item_id === id);
            const itemBranches = branches.filter(row => row.work_item_id === id);
            const sessions = check.session_files.filter(row => row.work_item_id === id);
            if (changes ? !files.length && !itemBranches.length && !sessions.length : !asks.length && !agents.length) return null;
            const fileRows = <ul className="m-0 grid list-disc gap-1 ps-5">
              {files.map(file => <li key={JSON.stringify([file.repo, file.branch, file.path])}><code>{file.repo} · {file.branch} · {file.path}</code></li>)}
            </ul>;
            return <section key={id} className="grid gap-2">
              {(ids.length > 1 || changes && !keeping) && <strong>{titleOf(id)}</strong>}
              {changes ? <>
                {/* Each unpushed branch in its own box: the branch and its repository, then its count or why
                    Cowork couldn't compare it, as the canvas's R10-Close-unpushed board draws it. */}
                {itemBranches.length > 0 && <ul className="m-0 grid list-none gap-1.5 p-0">
                  {itemBranches.map(row => <li key={JSON.stringify([row.repo, row.branch])}
                    className="grid gap-0.5 rounded-lg border border-solid border-line bg-bg px-3 py-2.5 text-[13px]">
                    <span className="min-w-0 [overflow-wrap:anywhere]"><code>{row.branch}</code><span className="text-[12px] text-ink-2"> · {row.repo}</span></span>
                    <span>{row.compare_error === null
                      ? t('lifecycle.branches.commits', { count: row.commits })
                      : <>{t('lifecycle.branches.compareFailed')}
                        <small className="block text-[12px] text-ink-3">{t(COMPARE_REASONS[row.compare_error])}</small></>}</span>
                  </li>)}
                </ul>}
                {files.length > 0 && (keeping ? <>
                  <h3 className="m-0 text-[12px] font-semibold text-ink-3">{t('lifecycle.branches.filesHeading')}</h3>
                  {fileRows}
                </> : fileRows)}
                {/* The close ends each session and removes its folders, which no recovery folder keeps. */}
                {sessions.map(row => <section key={row.session_id} className="grid gap-1">
                  <h3 className="m-0 text-[12px] font-semibold text-ink-3">{t('agents.sub_session_numbered', { number: row.number })}</h3>
                  <LostFiles files={row.files} count={row.count} unreadFolders={row.unread_folders} />
                </section>)}
              </> : <>
                {(asks.length > 0 || agents.length > 0) && <ul className="m-0 grid list-disc gap-1 ps-5">
                  {asks.map(ask => {
                    const known = snapshot?.open_asks.find(row => row.ask_id === ask.ask_id);
                    const row = { ...ask, kind: known?.kind, approval: known && isAntonApproval(known) };
                    return <li key={ask.ask_id}>{closeCheckAskLine(row, t) || ask.ask_id}</li>;
                  })}
                  {agents.map((agent, index) => <li key={agent.session_id}>{agentLine(t, agent, names[index])}</li>)}
                </ul>}
                {agents.map((agent, index) => {
                  const name = names[index];
                  if (agent.stop_capability === null || agent.launch_seq === null) return <p key={agent.session_id} className="m-0 text-ink-3">
                    {t('lifecycle.stopUnavailable', { name })}
                  </p>;
                  const choice = choices[agent.session_id] ?? initialChoice(agent);
                  return <RadioGroup key={agent.session_id} name={agent.session_id} aria-label={agentLine(t, agent, name)}
                    value={choice} onValueChange={value => choose(agent.session_id, value === 'keep' ? 'keep' : 'stop')} disabled={busy}
                    className="grid gap-1.5 rounded-lg border border-solid border-line bg-bg px-3 py-2.5 text-[13px]">
                    <Radio value="stop" size="sm" className="flex items-start gap-2">
                      <span>{t('lifecycle.stopAgent', { name })}
                        <small className="block text-[12px] text-ink-3">{t('lifecycle.stopHelp')}</small></span>
                    </Radio>
                    <Radio value="keep" size="sm" className="flex items-start gap-2">
                      <span>{t('lifecycle.keep')}<small className="block text-[12px] text-ink-3">{t('lifecycle.keepHelp', { name })}</small></span>
                    </Radio>
                  </RadioGroup>;
                })}
              </>}
            </section>;
          })}
          {!changes && !unavailable && <p className="m-0">{t(action === 'done' ? 'lifecycle.closeHelp' : 'lifecycle.dropHelp')}</p>}
        </>}
      </div>
    </ModalBody>
    <ModalFooter>
      {deleting ? <>
        <Button ref={backButton} disabled={busy} onClick={() => show('changes')}>{t('lifecycle.branches.back')}</Button>
        <Button disabled={busy || !live} variant="danger-solid" onClick={proceed}>{t('lifecycle.branches.delete')}</Button>
      </> : <>
        <Button ref={cancelButton} disabled={busy} onClick={cancel}>{t('lifecycle.cancel')}</Button>
        {keeping && !unavailable && <Button disabled={busy} onClick={() => show('delete')}>{t('lifecycle.branches.discard')}</Button>}
        <Button ref={keepButton} disabled={busy || !live} variant={changes && !keeping ? 'danger' : 'primary'} onClick={proceed}>
          {unavailable ? t('lifecycle.retry') : keeping
            ? t(action === 'done' ? 'lifecycle.branches.closeKeep' : 'lifecycle.branches.dropKeep', { count: branches.length })
            : t(changes ? 'lifecycle.discard' : proceedLabel)}
        </Button>
      </>}
    </ModalFooter>
  </Modal>;
}
