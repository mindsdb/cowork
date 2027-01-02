import { Check, CircleAlert, Info } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';
import type { ClaudeTrustAnswer, ClaudeTrustTarget } from '../../../../shared/factory-contract';
import { diagnostic } from '../../../../shared/diagnostics';
import type { ResumeFailure, ResumeResult } from '../../../../shared/factory-launch';
import { useTranslation } from '../../../lib/i18n';
import { host } from '../../../platform/host';
import Ico from '../../components/Icons';
import { Alert } from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import { TEXT_SLOT, withTextSlot } from '../../lib/textSlot';
import { displayFolder } from '../../terminal/userTerminalLabels';
import { startAgainFailedLine } from '../agent/resumeFailedLine';
import { NO_REFUSAL, resumeRefusal, type ResumeRefusal } from '../agent/useRelaunch';
import {
  asksForAnswer, claudeTrustFailure, insideRepositoryName, targetKey, type ClaudeTrustFailure, type ClaudeTrustRow,
} from './claudeTrust';
import '../../code/code.css';
import './claude-trust.css';

const ALERT = 'm-0 flex items-start gap-1.5 text-[12.5px] text-danger-text';
const STATUS = 'm-0 flex items-start gap-1.5 text-[12.5px] text-ink-2';
const NOTE = 'm-0 flex items-start gap-1.5 pb-2.5 pl-[38px] pr-3 text-[12px] leading-[18px] text-ink-3';

type Translate = (key: string, values?: Record<string, unknown>) => string;

/* The line under a folder inside a repository. Claude Code keys its trust
   on the whole repository, so it asks about the folder in each session
   until that repository is trusted. The repository is the one desktop main
   read the folder inside (insideRepositoryName). */
export function insideRepositoryText({ row, rows, short, t }: {
  row: ClaudeTrustRow; rows: readonly ClaudeTrustRow[]; short: boolean; t: Translate;
}): string {
  const repository = insideRepositoryName(row.state.kind === 'per_session' ? row.state.inside : null, rows);
  const form = short ? 'insideShort' : 'insideLong';
  return repository === null
    ? t(`claudeTrust.${form}Unnamed`)
    : t(`claudeTrust.${form}`, { repository });
}

/* What a control about a folder names it by: a repository's name, and an
   extra folder's or the Library folder's path, since two folders' last
   parts can be the same. */
export function trustTargetLabel(target: ClaudeTrustTarget): string {
  return target.kind === 'repository' ? target.name : displayFolder(target.folder, host.homeDir);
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
  /* The Skills page's card for a Start again that a skill dependency
     refused (SkillRefusal), which the wait's opener draws, as the agent's
     row does. */
  readonly skillRefusal: (dependency: NonNullable<ResumeRefusal['dependency']>) => ReactNode;
}

/* Why the Project's folders couldn't be read for the question. */
function readFailureText(failure: ClaudeTrustFailure, t: Translate): string {
  return failure === 'failed' ? t('claudeTrust.question.readFailed') : failureText(failure, t);
}

function failureText(failure: ClaudeTrustFailure, t: Translate): string {
  switch (failure) {
    case 'refused': return t('claudeTrust.question.changed');
    case 'gone': return t('projectSettings.notFound');
    case 'access': return t('claudeTrust.accessFailed');
    case 'failed': return t('claudeTrust.question.saveFailed');
  }
}

function Note({ icon, children }: { icon: typeof Info; children: ReactNode }) {
  return <p className={NOTE}>
    <Icon of={icon} size={14} className="mt-0.5 shrink-0" />
    <span>{children}</span>
  </p>;
}

/* One folder of the question. A folder it asks about offers Don't trust and
   Trust, and the wait form's working folder (`agent` set and the target
   `working`) offers Trust only, since Claude Code asks about that folder
   whatever the Project answers. */
function FolderRow({ row, rows, pick, onPick, disabled, agent }: {
  row: ClaudeTrustRow;
  rows: readonly ClaudeTrustRow[];
  pick: boolean | undefined;
  onPick: (trusted: boolean) => void;
  disabled: boolean;
  agent: string | undefined;
}) {
  const { t } = useTranslation('factory');
  const shown = displayFolder(row.target.folder, host.homeDir);
  const { state, target } = row;
  const working = agent !== undefined && target.working === true;
  return <div className="code-project-resource">
    <div className="code-project-resource__row flex w-full items-center gap-2">
      <span className="code-project-resource__main">
        <span className="code-project-resource__icon" aria-hidden="true">{Ico.folder(16)}</span>
        <span className="code-project-resource__identity">
          <strong>{target.library ? t('projectSettings.libraryFolder.title') : target.name}</strong>
          <code title={target.folder}>{shown}</code>
        </span>
      </span>
      {asksForAnswer(row) && <span className="claude-trust-pick flex flex-none items-center gap-1.5" role="group" aria-label={trustTargetLabel(target)}>
        {!working && <Button size="sm" variant="default" aria-pressed={pick === false} disabled={disabled} onClick={() => onPick(false)}>
          {t('claudeTrust.question.dontTrust')}
        </Button>}
        <Button size="sm" variant={pick === true ? 'primary' : 'default'} aria-pressed={pick === true} disabled={disabled} onClick={() => onPick(true)}>
          {t('claudeTrust.question.trust')}
        </Button>
      </span>}
      {state.kind === 'per_session' && <span className="flex-none whitespace-nowrap text-[12.5px] text-ink-3">{t('claudeTrust.question.perSession')}</span>}
    </div>
    {working && <Note icon={Info}>{t('claudeTrust.question.workingFolder', { agent })}</Note>}
    {state.kind === 'claude_trusts' && <Note icon={Check}>{t('claudeTrust.question.alreadyTrusted')}</Note>}
    {row.root !== undefined && asksForAnswer(row) && <Note icon={Info}>
      {withTextSlot(t('claudeTrust.question.trustsRoot', { root: TEXT_SLOT }),
        <code className="break-all font-mono text-[12px]" title={row.root}>{displayFolder(row.root, host.homeDir)}</code>)}
    </Note>}
    {state.kind === 'per_session' && state.refused === 'inside_repository' && <Note icon={Info}>
      {insideRepositoryText({ row, rows, short: false, t })}
    </Note>}
  </div>;
}

function Group({ title, rows, all, pickOf, onPick, disabled, agent }: {
  title: string;
  rows: readonly ClaudeTrustRow[];
  all: readonly ClaudeTrustRow[];
  pickOf: (row: ClaudeTrustRow) => boolean | undefined;
  onPick: (key: string, trusted: boolean) => void;
  disabled: boolean;
  agent: string | undefined;
}) {
  if (rows.length === 0) return null;
  return <section className="grid gap-1.5" aria-label={title}>
    <h3 className="m-0 text-[12.5px] font-semibold text-ink-3">{title}</h3>
    <div className="code-project-list claude-trust-list">
      {rows.map((row) => {
        const key = targetKey(row.target);
        return <FolderRow key={key} row={row} rows={all} pick={pickOf(row)} disabled={disabled} agent={agent}
          onPick={(trusted) => onPick(key, trusted)} />;
      })}
    </div>
  </section>;
}

function AllowsList(): ReactNode {
  const { t } = useTranslation('factory');
  return <>
    {t('claudeTrust.question.allows')}
    <ul className="m-0 mt-1 grid gap-0.5 pl-[18px]">
      <li>{t('claudeTrust.question.allowsFiles')}</li>
      <li>{withTextSlot(t('claudeTrust.question.allowsSettings', { settings: TEXT_SLOT }), <code className="font-mono text-[12px]">.claude</code>)}</li>
    </ul>
    {t('claudeTrust.question.holds')}
  </>;
}

/* Why the last Start again launched nothing. A skill dependency refusal
   draws the Skills page's card (`wait.skillRefusal`). `not_found` means the
   agent no longer waits on the prompt, as when the person answered it in the
   Terminal, so the saved answers apply from its next start. */
function StartAgainRefusal({ refusal, wait }: { refusal: ResumeRefusal; wait: ClaudeTrustWaitRestart }) {
  const { t } = useTranslation('factory');
  const { agent } = wait;
  if (refusal.dependency !== null) return wait.skillRefusal(refusal.dependency);
  if (refusal.reason === 'not_found') {
    return <p role="status" className={STATUS}>
      <Icon of={Info} size={14} className="mt-0.5 shrink-0" />{t('claudeTrust.question.noLongerWaits', { agent })}
    </p>;
  }
  return <p role="alert" className={ALERT}>
    <Icon of={CircleAlert} size={14} className="mt-0.5 shrink-0" />{startAgainFailedLine(refusal, t)}
  </p>;
}

/*
 * Asks once per folder whether the Project's Claude Code agents may work in
 * it, for each listed folder with no answer. A folder the Claude Code config
 * desktop main reads already trusts is asked with Trust picked, so one Save
 * records it for every config a tab starts with. A folder that can only be
 * asked about in each session is listed with no choice. The Library folder
 * shows under its own heading. Trust all picks Trust on every row and saves
 * nothing, so no click trusts a folder the person hasn't seen. Save answers
 * sends the picks once every row has one. Not now and the close button keep
 * nothing. A failed save keeps the dialog and the picks. A save that names a
 * folder the Project no longer holds reads the list again, and the picks of
 * the folders still listed stay. A save for a Project that no longer exists
 * turns Save off. `opensItself` says the question opened with no click, so
 * focus starts on its lead and a key meant for another field presses no
 * button.
 *
 * Opened from an agent that waits on Claude Code's folder-trust prompt
 * (`wait`), Save reads "Save and start Build again": it saves the picks, then
 * starts the agent again, and closes once desktop main started it. The
 * agent's working folder offers Trust only. With no folder left to answer,
 * as after the person answered on the Project's page, Save saves nothing
 * and only starts the agent again. A refused save starts nothing. A refused
 * Start again keeps the dialog with its reason, the answers saved, and
 * offers Retry only where a later try can fix it (RETRYABLE_START_AGAIN).
 * `readFailure` says the Project's folders couldn't be read, and keeps Save
 * off.
 */
export function ClaudeTrustQuestion({ projectName, wait, rows, readFailure = null, opensItself = false, onSave, onStale, onClose }: ({
  projectName: string;
  wait?: undefined;
} | {
  projectName?: undefined;
  wait: ClaudeTrustWaitRestart;
}) & {
  rows: readonly ClaudeTrustRow[];
  readFailure?: ClaudeTrustFailure | null;
  opensItself?: boolean;
  onSave: (answers: readonly ClaudeTrustAnswer[]) => Promise<void>;
  /* Reads the Project's folders again, after a save names one it no longer holds. */
  onStale: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('factory');
  const titleId = useId();
  const lead = useRef<HTMLParagraphElement>(null);
  const [picks, setPicks] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<ClaudeTrustFailure | null>(null);
  const [refusal, setRefusal] = useState<ResumeRefusal | null>(null);
  const listed = rows.filter((row) => row.state.kind !== 'trusted' && row.state.kind !== 'declined');
  const asked = listed.filter(asksForAnswer);
  /* A folder Claude Code already trusts starts with Trust picked. */
  const pickOf = (row: ClaudeTrustRow) => picks.get(targetKey(row.target)) ?? (row.state.kind === 'claude_trusts' ? true : undefined);
  const complete = (wait !== undefined || asked.length > 0) && asked.every((row) => pickOf(row) !== undefined);

  /* A new pick clears a failed save's line, except that the Project no
     longer exists, which no pick changes, so Save stays off. */
  const clearFailure = () => setFailure((current) => (current === 'gone' ? current : null));
  const pick = (key: string, trusted: boolean) => {
    setPicks((current) => new Map(current).set(key, trusted));
    clearFailure();
  };
  const trustAll = () => {
    setPicks(new Map(asked.map((row) => [targetKey(row.target), true])));
    clearFailure();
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
      const answers = asked.map((row) => ({ kind: row.target.kind, target: row.target.target, trusted: pickOf(row) === true }));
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
  const groupProps = { all: rows, pickOf, onPick: pick, disabled: saving, agent: wait?.agent };

  return <Modal open onClose={onClose} labelledBy={titleId} size="md" dismissible={!saving} initialFocus={opensItself ? lead : undefined}>
    <ModalHeader id={titleId} title={t('claudeTrust.question.title')} onClose={saving ? undefined : onClose} />
    <ModalBody style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <p ref={lead} tabIndex={opensItself ? -1 : undefined} className="m-0 text-ink-2 outline-none">
        {wait ? t('claudeTrust.question.waitLead', { agent: wait.agent }) : t('claudeTrust.question.lead', { project: projectName })}
      </p>
      <Alert variant="info"><AllowsList /></Alert>
      <Group title={t('claudeTrust.question.repositories')} rows={listed.filter((row) => row.target.kind === 'repository')} {...groupProps} />
      <Group title={t('claudeTrust.question.folders')} rows={listed.filter((row) => row.target.kind === 'extra_folder' && !row.target.library)}
        {...groupProps} />
      <Group title={t('projectSettings.libraryFolder.title')} rows={listed.filter((row) => row.target.library)} {...groupProps} />
      {!wait && <p className="m-0 text-[12px] leading-[18px] text-ink-3">{t('claudeTrust.question.footer')}</p>}
      {readFailure ? <p role="alert" className={ALERT}>
        <Icon of={CircleAlert} size={14} className="mt-0.5 shrink-0" />{readFailureText(readFailure, t)}
      </p> : failure && <p role="alert" className={ALERT}>
        <Icon of={CircleAlert} size={14} className="mt-0.5 shrink-0" />{failureText(failure, t)}
      </p>}
      {wait && refusal && <StartAgainRefusal refusal={refusal} wait={wait} />}
    </ModalBody>
    <ModalFooter cancel={<Button variant="subtle" disabled={saving} onClick={onClose}>{t('claudeTrust.question.later')}</Button>}>
      <Button variant="default" disabled={saving || asked.length === 0} onClick={trustAll}>{t('claudeTrust.question.trustAll')}</Button>
      {wait && retryable ? <Button variant="primary" disabled={saving} onClick={() => void retry(wait)}>{t('launch.retry')}</Button>
        : <Button variant="primary" disabled={saving || !complete || readFailure !== null || refusal !== null || failure === 'gone'}
          onClick={() => void save()}>
          {wait ? t('claudeTrust.question.saveAndStart', { agent: wait.agent }) : t('claudeTrust.question.save')}
        </Button>}
    </ModalFooter>
  </Modal>;
}
