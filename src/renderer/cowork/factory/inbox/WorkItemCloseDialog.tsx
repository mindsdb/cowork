import { useId, useRef } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { Radio, RadioGroup } from '../../components/ui/RadioGroup';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import { agentNamesTogether } from '../agents/agentNames';
import { closeCheckAskLine } from '../asks/askHeading';
import type { InboxSnapshot } from './inboxModel';
import type { LifecycleOperation } from './workItemLifecycleJournal';
import type { CloseCheck, CheckedAgent } from './workItemLifecycle';

export type StopChoice = 'stop' | 'keep';
export function initialChoice(agent: CheckedAgent): StopChoice {
  return agent.stop_capability === 'graceful' && agent.launch_seq !== null ? 'stop' : 'keep';
}

export interface CloseDialogState {
  operation: LifecycleOperation;
  check: CloseCheck;
  changes: boolean;
  changed: boolean;
  choices: Record<string, StopChoice>;
}

/* `live` is false while the Inbox's stream is down: Proceed waits until
   Cowork reconnects, and the dialog says so. */
export function WorkItemCloseDialog({ state, busy, live, snapshot, titleOf, choose, cancel, proceed }: {
  state: CloseDialogState; busy: boolean; live: boolean; snapshot: InboxSnapshot | null; titleOf: (id: string) => string;
  choose: (id: string, choice: StopChoice) => void; cancel: () => void; proceed: () => void;
}) {
  const { t } = useTranslation('factoryInbox');
  const titleId = useId();
  const cancelButton = useRef<HTMLButtonElement>(null);
  const { operation: { action, ids }, changes, check, changed, choices } = state;
  const unavailable = check.unavailable.length > 0;
  const title = changes ? t('lifecycle.changesTitle') : ids.length === 1
    ? t(action === 'done' ? 'lifecycle.closeTitle' : 'lifecycle.dropTitle', { title: titleOf(ids[0]) })
    : t(action === 'done' ? 'lifecycle.closeMany' : 'lifecycle.dropMany', { count: ids.length });
  return <Modal open size="sm" width="min(500px, 92vw)" labelledBy={titleId} onClose={cancel} dismissible={!busy} initialFocus={cancelButton}>
    <ModalHeader id={titleId} title={title} />
    <ModalBody>
      <div className="grid gap-3 break-words text-[13.5px] text-ink">
        {changed && <Alert role="status">{t('lifecycle.changed')}</Alert>}
        {!live && <Alert role="status">{t(action === 'done' ? 'lifecycle.closeWaits' : 'lifecycle.dropWaits')}</Alert>}
        {unavailable && <Alert role="alert" variant="warning">
          {t('lifecycle.checkFailed')}
          <ul className="mt-1 mb-0 grid list-disc gap-1 ps-5">
            {check.unavailable.map((row, index) => <li key={index}>
              {ids.length > 1 && <strong>{titleOf(row.work_item_id)} · </strong>}{row.reason}
            </li>)}
          </ul>
        </Alert>}
        {!changes && check.open_asks.length + check.running_agents.length > 0 && <p className="m-0">
          {t('lifecycle.openCount', { count: check.open_asks.length + check.running_agents.length })}
        </p>}
        {changes && <p className="m-0">{t('lifecycle.changesHelp')}</p>}
        {ids.map(id => {
          const asks = check.open_asks.filter(row => row.work_item_id === id);
          const agents = check.running_agents.filter(row => row.work_item_id === id);
          const names = agentNamesTogether(t, snapshot, agents.map(agent => ({ sessionId: agent.session_id, name: agent.name })));
          const files = check.uncommitted_files.filter(row => row.work_item_id === id);
          const branches = check.unpushed_branches.filter(row => row.work_item_id === id);
          if (changes ? !files.length && !branches.length : !asks.length && !agents.length) return null;
          return <section key={id} className="grid gap-2">
            {(ids.length > 1 || changes) && <strong>{titleOf(id)}</strong>}
            {changes ? <ul className="m-0 grid list-disc gap-1 ps-5">
              {files.map(file => <li key={JSON.stringify([file.repo, file.branch, file.path])}><code>{file.repo} · {file.branch} · {file.path}</code></li>)}
              {branches.map(row => <li key={JSON.stringify([row.repo, row.branch])}>{row.repo} · {t('lifecycle.unpushed', { branch: row.branch })}</li>)}
            </ul> : <>
              {(asks.length > 0 || agents.length > 0) && <ul className="m-0 grid list-disc gap-1 ps-5">
                {asks.map(ask => <li key={ask.ask_id}>{closeCheckAskLine(ask, t) || ask.ask_id}</li>)}
                {agents.map((agent, index) => <li key={agent.session_id}>{t('lifecycle.running', { name: names[index] })}</li>)}
              </ul>}
              {agents.map((agent, index) => {
                const name = names[index];
                if (agent.stop_capability === null || agent.launch_seq === null) return <p key={agent.session_id} className="m-0 text-ink-3">
                  {t('lifecycle.stopUnavailable', { name })}
                </p>;
                const choice = choices[agent.session_id] ?? initialChoice(agent);
                return <RadioGroup key={agent.session_id} name={agent.session_id} aria-label={t('lifecycle.running', { name })}
                  value={choice} onValueChange={value => choose(agent.session_id, value === 'keep' ? 'keep' : 'stop')} disabled={busy}
                  className="grid gap-1.5 rounded-lg border border-solid border-line bg-bg px-3 py-2.5 text-[13px]">
                  <Radio value="stop" size="sm" className="flex items-start gap-2">
                    <span>{t('lifecycle.stopAgent', { name })}
                      <small className="block text-[12px] text-ink-3">{t('lifecycle.stopHelp')}</small></span>
                  </Radio>
                  <Radio value="keep" size="sm" className="flex items-start gap-2">
                    <span>{t('lifecycle.keep')}<small className="block text-[12px] text-ink-3">{t('lifecycle.keepHelp')}</small></span>
                  </Radio>
                </RadioGroup>;
              })}
            </>}
          </section>;
        })}
        {!changes && !unavailable && <p className="m-0">{t(action === 'done' ? 'lifecycle.closeHelp' : 'lifecycle.dropHelp')}</p>}
      </div>
    </ModalBody>
    <ModalFooter>
      <Button ref={cancelButton} disabled={busy} onClick={cancel}>{t('lifecycle.cancel')}</Button>
      <Button disabled={busy || !live} variant={changes ? 'danger' : 'primary'} onClick={proceed}>
        {t(unavailable ? 'lifecycle.retry' : changes ? 'lifecycle.discard' : action === 'done' ? 'lifecycle.closeAnyway' : 'lifecycle.dropAnyway')}
      </Button>
    </ModalFooter>
  </Modal>;
}
