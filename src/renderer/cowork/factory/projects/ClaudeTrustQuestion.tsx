import { Check, CircleAlert, Info } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import type { ClaudeTrustAnswer } from '../../../../shared/factory-contract';
import { diagnostic } from '../../../../shared/diagnostics';
import type { ResumeFailure, ResumeResult } from '../../../../shared/factory-launch';
import { useTranslation } from '../../../lib/i18n';
import { host } from '../../../platform/host';
import Ico from '../../components/Icons';
import { Alert } from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import { displayFolder } from '../../terminal/userTerminalLabels';
import { startAgainFailedLine } from '../agent/resumeFailedLine';
import { NO_REFUSAL, resumeRefusal, type ResumeRefusal } from '../agent/useRelaunch';
import { claudeTrustFailure, repositoryHolding, targetKey, type ClaudeTrustFailure, type ClaudeTrustRow } from './claudeTrust';
import '../../code/code.css';
import './claude-trust.css';

const SETTINGS_SLOT = '\u0000settings\u0000';
const ALERT = 'm-0 flex items-start gap-1.5 text-[12.5px] text-danger-text';
const NOTE = 'm-0 flex items-start gap-1.5 pb-2.5 pl-[38px] pr-3 text-[12px] leading-[18px] text-ink-3';

/* The line under a folder inside a repository, which Claude Code would key
   on the whole repository, so it asks about the folder in each session. */
export function insideRepositoryText({ row, rows, short, t }: {
  row: ClaudeTrustRow; rows: readonly ClaudeTrustRow[]; short: boolean; t: (key: string, values?: Record<string, unknown>) => string;
}): string {
  const repository = repositoryHolding(row.target.folder, rows);
  const form = short ? 'insideShort' : 'insideLong';
  return repository === null
    ? t(`claudeTrust.${form}Unnamed`)
    : t(`claudeTrust.${form}`, { repository });
}

/* The Start again refusals a later try can fix: desktop main couldn't read
   the agent's state from the sidecar, or a quit or a store change came
   between, and it stopped nothing. Every other refusal shows with no Retry. */
const RETRYABLE_START_AGAIN: ReadonlySet<ResumeFailure> = new Set(['unavailable']);

/* The question opened from a Claude Code agent that waits on Claude Code's
   folder-trust prompt: `agent` names it, and `startAgain` asks desktop main
   to start it again in its Terminal (FactoryLaunchBridge.startAgain). */
export interface ClaudeTrustWaitRestart {
  readonly agent: string;
  readonly startAgain: () => Promise<ResumeResult>;
}

/* Why the Project's folders couldn't be read for the question. */
function readFailureText(failure: ClaudeTrustFailure, t: (key: string) => string): string {
  return failure === 'failed' ? t('claudeTrust.question.readFailed') : failureText(failure, t);
}

function failureText(failure: ClaudeTrustFailure, t: (key: string) => string): string {
  switch (failure) {
    case 'refused': return t('claudeTrust.question.changed');
    case 'gone': return t('projectSettings.notFound');
    case 'access': return t('workPicks.accessError');
    case 'failed': return t('claudeTrust.question.saveFailed');
  }
}

function FolderRow({ row, rows, pick, onPick, disabled }: {
  row: ClaudeTrustRow;
  rows: readonly ClaudeTrustRow[];
  pick: boolean | undefined;
  onPick: (trusted: boolean) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation('factory');
  const shown = displayFolder(row.target.folder, host.homeDir);
  const { state } = row;
  return <div className="code-project-resource">
    <div className="code-project-resource__row flex w-full items-center gap-2">
      <span className="code-project-resource__main">
        <span className="code-project-resource__icon" aria-hidden="true">{Ico.folder(16)}</span>
        <span className="code-project-resource__identity">
          <strong>{row.target.name}</strong>
          <code title={row.target.folder}>{shown}</code>
        </span>
      </span>
      {state.kind === 'ask' && <span className="claude-trust-pick flex flex-none items-center gap-1.5" role="group" aria-label={row.target.name}>
        <Button size="sm" variant="default" aria-pressed={pick === false} disabled={disabled} onClick={() => onPick(false)}>
          {t('claudeTrust.question.dontTrust')}
        </Button>
        <Button size="sm" variant={pick === true ? 'primary' : 'default'} aria-pressed={pick === true} disabled={disabled} onClick={() => onPick(true)}>
          {t('claudeTrust.question.trust')}
        </Button>
      </span>}
      {state.kind === 'claude_trusts' && <span className="flex flex-none items-center gap-1.5 whitespace-nowrap text-[12.5px] text-ink-3">
        <Icon of={Check} size={14} />{t('claudeTrust.question.alreadyTrusted')}
      </span>}
      {state.kind === 'per_session' && <span className="flex-none whitespace-nowrap text-[12.5px] text-ink-3">{t('claudeTrust.question.perSession')}</span>}
    </div>
    {state.kind === 'per_session' && state.refused === 'inside_repository' && <p className={NOTE}>
      <Icon of={Info} size={14} className="mt-0.5 shrink-0" />
      <span>{insideRepositoryText({ row, rows, short: false, t })}</span>
    </p>}
  </div>;
}

function Group({ title, rows, all, picks, onPick, disabled }: {
  title: string;
  rows: readonly ClaudeTrustRow[];
  all: readonly ClaudeTrustRow[];
  picks: ReadonlyMap<string, boolean>;
  onPick: (key: string, trusted: boolean) => void;
  disabled: boolean;
}) {
  if (rows.length === 0) return null;
  return <section className="grid gap-1.5" aria-label={title}>
    <h3 className="m-0 text-[12.5px] font-semibold text-ink-3">{title}</h3>
    <div className="code-project-list claude-trust-list">
      {rows.map((row) => {
        const key = targetKey(row.target);
        return <FolderRow key={key} row={row} rows={all} pick={picks.get(key)} disabled={disabled}
          onPick={(trusted) => onPick(key, trusted)} />;
      })}
    </div>
  </section>;
}

function AllowsList(): ReactNode {
  const { t } = useTranslation('factory');
  const settings = t('claudeTrust.question.allowsSettings', { settings: SETTINGS_SLOT }).split(SETTINGS_SLOT);
  return <>
    {t('claudeTrust.question.allows')}
    <ul className="m-0 mt-1 grid gap-0.5 pl-[18px]">
      <li>{t('claudeTrust.question.allowsFiles')}</li>
      <li>{settings.flatMap((piece, index) => index === 0 ? [piece] : [<code key={index} className="font-mono text-[12px]">.claude</code>, piece])}</li>
    </ul>
    {t('claudeTrust.question.holds')}
  </>;
}

/*
 * Asks once per folder whether the Project's Claude Code agents may work in
 * it, for each listed folder with no answer. A folder Claude Code already
 * trusts, or one that can only be asked about in each session, is listed
 * with no choice. Trust all picks Trust on every row and saves nothing, so
 * no click trusts a folder the person hasn't seen. Save answers sends the
 * picks once every row has one. Not now and the close button keep nothing.
 * A failed save keeps the dialog and the picks. A save that names a folder
 * the Project no longer holds reads the list again, and the picks of the
 * folders still listed stay.
 *
 * Opened from an agent that waits on Claude Code's folder-trust prompt
 * (`wait`), Save reads "Save and start Build again": it saves the picks, then
 * starts the agent again, and closes once desktop main started it. With no
 * folder left to answer, as after the person answered on the Project's
 * page, Save saves nothing and only starts the agent again. A refused save
 * starts nothing. A refused Start again keeps the dialog with its reason,
 * the answers saved, and offers Retry only where a later try can fix it
 * (RETRYABLE_START_AGAIN). `readFailure` says the Project's folders
 * couldn't be read, and keeps Save off.
 */
export function ClaudeTrustQuestion({ projectName, wait, rows, readFailure = null, onSave, onStale, onClose }: ({
  projectName: string;
  wait?: undefined;
} | {
  projectName?: undefined;
  wait: ClaudeTrustWaitRestart;
}) & {
  rows: readonly ClaudeTrustRow[];
  readFailure?: ClaudeTrustFailure | null;
  onSave: (answers: readonly ClaudeTrustAnswer[]) => Promise<void>;
  /* Reads the Project's folders again, after a save names one it no longer holds. */
  onStale: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('factory');
  const titleId = useId();
  const [picks, setPicks] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<ClaudeTrustFailure | null>(null);
  const [refusal, setRefusal] = useState<ResumeRefusal | null>(null);
  const listed = rows.filter((row) => row.state.kind !== 'trusted' && row.state.kind !== 'declined');
  const asked = listed.filter((row) => row.state.kind === 'ask');
  const complete = (wait !== undefined || asked.length > 0) && asked.every((row) => picks.has(targetKey(row.target)));

  const pick = (key: string, trusted: boolean) => {
    setPicks((current) => new Map(current).set(key, trusted));
    setFailure(null);
  };
  const trustAll = () => {
    setPicks(new Map(asked.map((row) => [targetKey(row.target), true])));
    setFailure(null);
  };
  /* Starts the waiting agent again, and says whether desktop main did. */
  const startAgain = async (restart: ClaudeTrustWaitRestart): Promise<boolean> => {
    setRefusal(null);
    try {
      const result = await restart.startAgain();
      if (result.ok) return true;
      setRefusal(resumeRefusal(result));
    } catch (error) {
      diagnostic('renderer.factory', 'WARNING', 'start_again_failed', error);
      setRefusal(NO_REFUSAL);
    }
    return false;
  };
  const save = async () => {
    setSaving(true);
    setFailure(null);
    try {
      /* A folder Claude Code already trusts saves as Trust too, so the next
         Claude Code launch records it in a profile that lacks it. */
      const trustedAlready = listed.filter((row) => row.state.kind === 'claude_trusts');
      const answers = [
        ...asked.map((row) => ({ kind: row.target.kind, target: row.target.target, trusted: picks.get(targetKey(row.target)) === true })),
        ...trustedAlready.map((row) => ({ kind: row.target.kind, target: row.target.target, trusted: true })),
      ];
      /* The route refuses a save with no answer. */
      if (answers.length > 0) await onSave(answers);
      if (wait === undefined || await startAgain(wait)) onClose();
    } catch (error) {
      const failed = claudeTrustFailure(error);
      setFailure(failed);
      if (failed === 'refused') onStale();
    } finally {
      setSaving(false);
    }
  };
  const retry = async (restart: ClaudeTrustWaitRestart) => {
    setSaving(true);
    try {
      if (await startAgain(restart)) onClose();
    } finally {
      setSaving(false);
    }
  };
  const retryable = refusal !== null && refusal.reason !== null && RETRYABLE_START_AGAIN.has(refusal.reason);

  return <Modal open onClose={onClose} labelledBy={titleId} size="md" dismissible={!saving}>
    <ModalHeader id={titleId} title={t('claudeTrust.question.title')} onClose={saving ? undefined : onClose} />
    <ModalBody style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <p className="m-0 text-ink-2">{wait ? t('claudeTrust.question.waitLead', { agent: wait.agent }) : t('claudeTrust.question.lead', { project: projectName })}</p>
      <Alert variant="info"><AllowsList /></Alert>
      <Group title={t('claudeTrust.question.repositories')} rows={listed.filter((row) => row.target.kind === 'repository')}
        all={rows} picks={picks} onPick={pick} disabled={saving} />
      <Group title={t('claudeTrust.question.folders')} rows={listed.filter((row) => row.target.kind === 'extra_folder')}
        all={rows} picks={picks} onPick={pick} disabled={saving} />
      {!wait && <p className="m-0 text-[12px] leading-[18px] text-ink-3">{t('claudeTrust.question.footer')}</p>}
      {readFailure ? <p role="alert" className={ALERT}>
        <Icon of={CircleAlert} size={14} className="mt-0.5 shrink-0" />{readFailureText(readFailure, t)}
      </p> : failure && <p role="alert" className={ALERT}>
        <Icon of={CircleAlert} size={14} className="mt-0.5 shrink-0" />{failureText(failure, t)}
      </p>}
      {refusal && <p role="alert" className={ALERT}>
        <Icon of={CircleAlert} size={14} className="mt-0.5 shrink-0" />{startAgainFailedLine(refusal, t)}
      </p>}
    </ModalBody>
    <ModalFooter cancel={<Button variant="subtle" disabled={saving} onClick={onClose}>{t('claudeTrust.question.later')}</Button>}>
      <Button variant="default" disabled={saving || asked.length === 0} onClick={trustAll}>{t('claudeTrust.question.trustAll')}</Button>
      {wait && retryable ? <Button variant="primary" disabled={saving} onClick={() => void retry(wait)}>{t('launch.retry')}</Button>
        : <Button variant="primary" disabled={saving || !complete || readFailure !== null || refusal !== null} onClick={() => void save()}>
          {wait ? t('claudeTrust.question.saveAndStart', { agent: wait.agent }) : t('claudeTrust.question.save')}
        </Button>}
    </ModalFooter>
  </Modal>;
}
