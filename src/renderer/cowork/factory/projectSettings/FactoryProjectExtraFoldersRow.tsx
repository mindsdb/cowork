import type { TFunction } from 'i18next';
import { CircleAlert, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react';

import { useTranslation } from '../../../lib/i18n';
import { factoryLaunch, host } from '../../../platform/host';
import { EXTRA_FOLDERS_MAX, type ExtraFolderRefusalDetail } from '../../../../shared/factory-contract';
import type { ExtraFolderLink } from '../../../../shared/factory-launch';
import Ico from '../../components/Icons';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import Tooltip from '../../components/ui/Tooltip';
import { displayFolder } from '../../terminal/userTerminalLabels';
import { dismissClaudeTrustQuestion, targetKey, trustAnswer, type ClaudeTrustRow } from '../projects/claudeTrust';
import { ClaudeTrustLine } from '../projects/ClaudeTrustLine';
import { ClaudeTrustQuestion } from '../projects/ClaudeTrustQuestion';
import { useClaudeTrust } from '../projects/useClaudeTrust';
import { extraFoldersFailure, readExtraFolders, saveExtraFolders, type ExtraFoldersFailure } from './extraFolders';
/* The list takes Code's Repositories list look, whose rules live in code.css. */
import '../../code/code.css';

/* The row's read of the saved list. */
type Loaded =
  | { readonly kind: 'loading' }
  | { readonly kind: 'unread'; readonly failure: ExtraFoldersFailure }
  | { readonly kind: 'read'; readonly saved: readonly string[] };

/* What the row's error line says went wrong: the folder picker or desktop
   main's check of the pick failed, desktop main refused the pick as the
   sidecar's Save would (`add`), or a Save failed. */
type Problem =
  | { readonly action: 'pick' }
  | { readonly action: 'add'; readonly refusal: ExtraFolderRefusalDetail }
  | { readonly action: 'save'; readonly failure: ExtraFoldersFailure };

const NO_LINKS: ReadonlyMap<string, readonly ExtraFolderLink[]> = new Map();

/* Desktop main's answer for the saved list it checked: the links each of
   its folders holds. */
interface SavedLinks {
  readonly saved: readonly string[] | null;
  readonly links: ReadonlyMap<string, readonly ExtraFolderLink[]>;
}

/* A picked folder that holds what a link in the user's agent config points
   to, waiting on Add anyway or Don't add. */
interface PendingAdd {
  readonly folder: string;
  readonly links: readonly ExtraFolderLink[];
}

const LINE = 'm-0 mt-1 text-xs text-ink-3';
const ICON_LINE = 'm-0 mt-1 flex items-start gap-1.5 text-xs';
/* A path in a line, in the type of a folder's path in the list. */
const PATH = 'break-all font-mono text-[12px]';
/* A folder's note, under its path and level with its name. */
const NOTE_LINE = 'm-0 flex items-start gap-1.5 pb-2 pl-[38px] pr-3 text-xs text-warning-text';

/* Stand in for the folder's path and a link's path in a translated line, so
   each path renders as code wherever the locale puts it. */
const PATH_SLOT = '\u0000';
const LINK_SLOT = '\u0001';

/* The name the list shows above a folder's path: its last part, as Cowork's
   Repositories list names a folder. */
function folderName(folder: string): string {
  return folder.replace(/\/+$/, '').split('/').pop() || folder;
}

function RefusalLine({ refusal, t }: { refusal: ExtraFolderRefusalDetail; t: TFunction }) {
  const [before, after = ''] = t(`projectSettings.extraFolders.refusals.${refusal.code}`, { folder: PATH_SLOT }).split(PATH_SLOT);
  return <span>{before}<code className={PATH}>{displayFolder(refusal.folder, host.homeDir)}</code>{after}</span>;
}

/* Which harness loads what the links point to, as the line's `harness`
   select names it: Claude Code, Codex, or both. */
function harnessesOf(links: readonly ExtraFolderLink[]): 'claude_code' | 'codex' | 'both' {
  const claudeCode = links.some((link) => link.harness === 'claude_code');
  const codex = links.some((link) => link.harness === 'codex');
  return claudeCode && codex ? 'both' : claudeCode ? 'claude_code' : 'codex';
}

/* A line that names what the links point to: the first link's path as code,
   and how many more there are. `folder`, when given, is the folder's path as
   code too. */
function LinksLine({ textKey, links, folder, t }: {
  textKey: 'linkWarning' | 'linkNote'; links: readonly ExtraFolderLink[]; folder?: string; t: TFunction;
}) {
  const text = t(`projectSettings.extraFolders.${textKey}`, {
    folder: PATH_SLOT, link: LINK_SLOT, harness: harnessesOf(links), more: links.length - 1,
  });
  const parts: ReactNode[] = [];
  text.split(PATH_SLOT).forEach((piece, index) => {
    if (index > 0 && folder !== undefined) parts.push(<code key={`folder${index}`} className={PATH}>{displayFolder(folder, host.homeDir)}</code>);
    piece.split(LINK_SLOT).forEach((words, at) => {
      if (at > 0) parts.push(<code key={`link${index}.${at}`} className={PATH}>{displayFolder(links[0].link, host.homeDir)}</code>);
      parts.push(words);
    });
  });
  return <span>{parts}</span>;
}

function problemText({ t, problem }: { t: TFunction; problem: Problem }): ReactNode {
  if (problem.action === 'pick') return t('code:projectResources.errors.chooseFolder');
  if (problem.action === 'add') return <RefusalLine refusal={problem.refusal} t={t} />;
  const { failure } = problem;
  switch (failure.kind) {
    case 'refused': return <RefusalLine refusal={failure.refusal} t={t} />;
    case 'gone': return t('projectSettings.notFound');
    case 'access': return t('workPicks.accessError');
    case 'failed': return t('workPicks.saveError');
  }
}

/* The error line under the row, in a field error's type and color
   (Field.tsx). The button the problem is about names it by `id`. The line
   sits below the list and its warning, so each new problem scrolls it into
   the dialog's view. */
function ProblemLine({ id, problem }: { id: string; problem: Problem }) {
  const { t } = useTranslation('factory');
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => { line.current?.scrollIntoView?.({ block: 'nearest' }); }, [problem]);
  return <p ref={line} id={id} role="alert" className={`${ICON_LINE} text-danger-text`}>
    <Icon of={CircleAlert} size={14} className="mt-px shrink-0" />
    {problem.action === 'add' || (problem.action === 'save' && problem.failure.kind === 'refused')
      ? problemText({ t, problem }) : <span>{problemText({ t, problem })}</span>}
  </p>;
}

/* The row's Claude Code trust lines: the saved list's rows, Trust's save,
   and Answer, which opens the Project's question (null where the row can't
   open it). */
interface TrustLines {
  readonly rows: readonly ClaudeTrustRow[];
  readonly onTrust: (row: ClaudeTrustRow) => Promise<void>;
  readonly onAnswer: (() => void) | undefined;
}

/* The list, with a note under each folder that holds what a link in the
   user's agent config points to (`linked`), and the line that says what
   Claude Code does with a saved folder (`trust`, null while it is off). Once
   a line's Trust lands, focus moves to its folder's name. */
function FolderList({ folders, linked, busy, onRemove, trust }: {
  folders: readonly string[];
  linked: ReadonlyMap<string, readonly ExtraFolderLink[]>;
  busy: boolean;
  onRemove: (folder: string) => void;
  trust: TrustLines | null;
}) {
  const { t } = useTranslation('factory');
  const names = useRef(new Map<string, HTMLElement>());
  return <div className="code-project-list mb-1.5 mt-2">
    {folders.map((folder) => {
      const shown = displayFolder(folder, host.homeDir);
      const links = linked.get(folder);
      const trustRow = trust?.rows.find((row) => targetKey(row.target) === targetKey({ kind: 'extra_folder', target: folder }));
      return <div className="code-project-resource" key={folder}>
        <div className="code-project-resource__row flex w-full items-center">
          <span className="code-project-resource__main">
            <span className="code-project-resource__icon" aria-hidden="true">{Ico.folder(16)}</span>
            <span className="code-project-resource__identity">
              <strong tabIndex={-1} className="outline-none" ref={(node) => {
                if (node) names.current.set(folder, node);
                else names.current.delete(folder);
              }}>{folderName(folder)}</strong>
              <code title={folder}>{shown}</code>
            </span>
          </span>
        </div>
        <Tooltip content={t('projectSettings.extraFolders.remove')}>
          <Button icon size="sm" variant="subtle" className="code-project-resource__remove" disabled={busy}
            aria-label={t('projectSettings.extraFolders.removeFolder', { folder: shown })} onClick={() => onRemove(folder)}>
            {Ico.close(12)}
          </Button>
        </Tooltip>
        {links && <p className={NOTE_LINE}>
          <Icon of={TriangleAlert} size={14} className="mt-px shrink-0" />
          <LinksLine textKey="linkNote" links={links} t={t} />
        </p>}
        {trust && trustRow && <ClaudeTrustLine row={trustRow} rows={trust.rows} place="folder" onTrust={trust.onTrust}
          onTrusted={() => names.current.get(folder)?.focus()} onAnswer={trust.onAnswer} />}
      </div>;
    })}
  </div>;
}

/* The warning a pick that holds what the user's agent config links to gets
   in place of joining the list: it names the folder and the first link, and
   the folder joins the list only on Add anyway. Focus starts on Don't add. */
function PendingAddWarning({ pending, onAdd, onCancel }: { pending: PendingAdd; onAdd: () => void; onCancel: () => void }) {
  const { t } = useTranslation('factory');
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus(); }, [pending]);
  return <div role="alert" className="mt-2">
    <p className={`${ICON_LINE} text-warning-text`}>
      <Icon of={TriangleAlert} size={14} className="mt-px shrink-0" />
      <LinksLine textKey="linkWarning" links={pending.links} folder={pending.folder} t={t} />
    </p>
    <div className="mt-1.5 flex gap-1.5 pl-5">
      <Button size="sm" variant="subtle" onClick={onAdd}>{t('projectSettings.extraFolders.addAnyway')}</Button>
      <Button ref={cancel} size="sm" variant="subtle" onClick={onCancel}>{t('projectSettings.extraFolders.dontAdd')}</Button>
    </div>
  </div>;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((folder, index) => folder === b[index]);
}

/* Where the row leaves Save while its list differs from the saved one, so
   the dialog's own Save changes saves the list too. It answers whether the
   list saved; a refusal shows on the row, and the dialog stays open. */
export type PendingExtraFoldersSave = MutableRefObject<(() => Promise<boolean>) | null>;

/*
 * The Extra folders row in a project's Factory settings: folders outside the
 * project that every agent of the project may read and write, such as a
 * notes or prompts folder. Add extra folder picks one, the X takes one off,
 * and the row's own Save extra folders saves the whole list, as the Linear team
 * row saves on its own. The dialog's Save changes saves an unsaved list
 * first, through pendingSaveRef. The sidecar checks each folder on Save. A
 * refusal keeps the picked folders, names the folder it refused and why,
 * and leaves Save on. A saved list shows no Save, so when Save held focus,
 * focus moves to Add extra folder. Under each saved folder, a line says what
 * Claude Code does with it (ClaudeTrustLine). With `projectName`, an
 * unanswered folder's Answer opens the Project's trust question over the
 * dialog, and closing it keeps its folders out of the question's next
 * automatic opening, as the Repositories card's does.
 */
export function FactoryProjectExtraFoldersRow({ projectId, projectName, disabled, pendingSaveRef }: {
  projectId: string;
  /* The project's name, which the trust question's lead names. */
  projectName?: string;
  disabled?: boolean;
  pendingSaveRef?: PendingExtraFoldersSave;
}) {
  const { t } = useTranslation('factory');
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  /* The list as the user edits it, or null while it is the saved list. */
  const [draft, setDraft] = useState<readonly string[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [pending, setPending] = useState<PendingAdd | null>(null);
  /* The links each folder of the saved list holds, from desktop main's
     check of that list, and those of each folder added with Add anyway. */
  const [savedLinks, setSavedLinks] = useState<SavedLinks>({ saved: null, links: NO_LINKS });
  const [addedLinks, setAddedLinks] = useState<ReadonlyMap<string, readonly ExtraFolderLink[]>>(new Map());
  const problemId = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  /* Set when Save held focus as the list saved, so focus moves to Add extra
     folder once Save leaves. */
  const focusAdd = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    readExtraFolders({ projectId, signal: controller.signal }).then(
      (answer) => { if (!controller.signal.aborted) setLoaded({ kind: 'read', saved: answer.folders }); },
      (error: unknown) => { if (!controller.signal.aborted) setLoaded({ kind: 'unread', failure: extraFoldersFailure(error) }); },
    );
    return () => controller.abort();
  }, [projectId, attempt]);

  useLayoutEffect(() => {
    if (!focusAdd.current) return;
    focusAdd.current = false;
    addButton.current?.focus();
  }, [loaded, pending]);

  const saved = loaded.kind === 'read' ? loaded.saved : null;
  const folders = draft ?? saved ?? [];

  /* Each read or Save of the list asks desktop main which saved folders hold
     what a link in the user's agent config points to, so a folder saved
     before the warning existed, or a link made since, still shows its note.
     A failed check shows no notes: those folders are saved already, and the
     note only explains them. */
  useEffect(() => {
    if (saved === null || saved.length === 0) return undefined;
    let current = true;
    const checking = factoryLaunch.checkExtraFolders?.(saved) ?? Promise.resolve(null);
    void checking.then(
      (checks) => {
        if (!current) return;
        const found = new Map<string, readonly ExtraFolderLink[]>();
        saved.forEach((folder, index) => {
          const check = checks?.[index];
          if (check?.kind === 'links') found.set(folder, check.links);
        });
        setSavedLinks({ saved, links: found });
      },
      () => { if (current) setSavedLinks({ saved, links: NO_LINKS }); },
    );
    return () => { current = false; };
  }, [saved]);
  /* The notes of the list as it was last checked, and none for a list read
     or saved since. */
  const savedLinkNotes = savedLinks.saved === saved ? savedLinks.links : NO_LINKS;
  const dirty = saved !== null && draft !== null && !sameList(draft, saved);
  /* The saved list's Claude Code trust, read once the list loads and again
     whenever it saves. */
  const trust = useClaudeTrust(projectId, { active: saved !== null, revision: saved?.join('\u0000') ?? '' });
  const trustRows = trust.load.kind === 'ready' ? trust.load.rows : null;
  /* Set by a folder's Answer, which opens the Project's trust question. */
  const [answering, setAnswering] = useState(false);
  const trustLines: TrustLines | null = trustRows && {
    rows: trustRows,
    onTrust: (row: ClaudeTrustRow) => trust.save([trustAnswer(row)]),
    onAnswer: projectName === undefined ? undefined : () => setAnswering(true),
  };

  const edit = (next: readonly string[]) => {
    setDraft(next);
    setProblem(null);
  };

  /* A pick asks desktop main first. A refusal names the folder as the
     sidecar's Save would, and a folder that holds what a link in the user's
     agent config points to waits on the warning. A shell whose preload
     predates the check answers null, and the folder joins the list as the
     sidecar's Save decides. A check that fails adds nothing. */
  const pick = async () => {
    try {
      const result = await host.pickCodeFolder();
      if (!result.ok || !result.path) {
        if (!result.cancelled) setProblem({ action: 'pick' });
        return;
      }
      const folder = result.path;
      if (folders.includes(folder)) return;
      const [check] = await factoryLaunch.checkExtraFolders?.([folder]) ?? [];
      if (check?.kind === 'config_folder') {
        setProblem({ action: 'add', refusal: { code: 'user_config_folder', folder } });
      } else if (check?.kind === 'links') {
        setProblem(null);
        setPending({ folder, links: check.links });
      } else {
        edit([...folders, folder]);
      }
    } catch {
      setProblem({ action: 'pick' });
    }
  };

  const addPending = () => {
    if (!pending) return;
    setAddedLinks((links) => new Map(links).set(pending.folder, pending.links));
    if (!folders.includes(pending.folder)) edit([...folders, pending.folder]);
    setPending(null);
    focusAdd.current = true;
  };

  const cancelPending = () => {
    setPending(null);
    focusAdd.current = true;
  };

  const save = async (): Promise<boolean> => {
    setSaving(true);
    setProblem(null);
    try {
      const answer = await saveExtraFolders({ projectId, folders });
      focusAdd.current = document.activeElement === saveButton.current;
      setLoaded({ kind: 'read', saved: answer.folders });
      setDraft(null);
      return true;
    } catch (error) {
      setProblem({ action: 'save', failure: extraFoldersFailure(error) });
      return false;
    } finally {
      setSaving(false);
    }
  };

  /* After every render, so the dialog's Save always runs this render's save. */
  useEffect(() => {
    if (!pendingSaveRef) return undefined;
    pendingSaveRef.current = dirty ? save : null;
    return () => { pendingSaveRef.current = null; };
  });

  const rowTitle = t('projectSettings.extraFolders.title');
  const saveLabel = saving ? t('code:projectSettings.saving') : t('projectSettings.extraFolders.save');
  const full = folders.length >= EXTRA_FOLDERS_MAX;

  let status: ReactNode = null;
  if (loaded.kind === 'loading') status = <p className={LINE}>{t('projectSettings.extraFolders.loading')}</p>;
  else if (loaded.kind === 'unread') {
    status = <p className={LINE}>{loaded.failure.kind === 'gone' ? t('projectSettings.notFound') : t('projectSettings.extraFolders.loadFailed')}</p>;
  } else if (full) status = <p className={LINE}>{t('projectSettings.extraFolders.full', { count: EXTRA_FOLDERS_MAX })}</p>;

  let actions: ReactNode = null;
  if (loaded.kind === 'unread' && loaded.failure.kind !== 'gone') {
    actions = <Button size="sm" variant="subtle" onClick={() => {
      setLoaded({ kind: 'loading' });
      setAttempt((value) => value + 1);
    }}>{t('startBox.retry')}</Button>;
  } else if (saved !== null) {
    actions = <>
      <Button ref={addButton} size="sm" variant="subtle" disabled={disabled || saving || full || pending !== null} focusableWhenDisabled
        aria-describedby={problem?.action === 'pick' || problem?.action === 'add' ? problemId : undefined} onClick={() => void pick()}>
        {Ico.plus(14)} {t('projectSettings.extraFolders.add')}
      </Button>
      {(dirty || saving) && <Button ref={saveButton} size="sm" variant="primary" disabled={disabled || saving} focusableWhenDisabled
        aria-label={saveLabel + ' · ' + rowTitle} aria-describedby={problem?.action === 'save' ? problemId : undefined}
        onClick={() => void save()}>
        {saveLabel}
      </Button>}
    </>;
  }

  return <div className="flex items-center py-3" aria-label={rowTitle} role="group">
    <div className="min-w-0 flex-1">
      <strong className="block font-body text-sm leading-6 text-ink">{rowTitle}</strong>
      <p className={LINE}>{t('projectSettings.extraFolders.lead')}</p>
      {saved !== null && (folders.length === 0
        ? <p className={LINE}>{t('projectSettings.extraFolders.none')}</p>
        : <>
          <FolderList folders={folders} linked={new Map([...savedLinkNotes, ...addedLinks])} busy={Boolean(disabled) || saving}
            onRemove={(folder) => edit(folders.filter((item) => item !== folder))} trust={trustLines} />
          <p className={`${ICON_LINE} text-warning-text`}>
            <Icon of={TriangleAlert} size={14} className="mt-px shrink-0" />
            <span>{t('projectSettings.extraFolders.warning')}</span>
          </p>
        </>)}
      {/* The live region stays in the document, so the read's progress and
          the limit line are read out when they change. */}
      {pending && <PendingAddWarning pending={pending} onAdd={addPending} onCancel={cancelPending} />}
      <div role="status">{status}</div>
      {problem && <ProblemLine id={problemId} problem={problem} />}
      {answering && projectName !== undefined && trustRows && <ClaudeTrustQuestion projectName={projectName} rows={trustRows}
        onSave={trust.save} onStale={trust.reread} onClose={() => {
          dismissClaudeTrustQuestion(projectId, trustRows);
          setAnswering(false);
        }} />}
    </div>
    {/* Each button keeps its label on one line. Where two don't fit side by
        side, as in German or French, the second goes under the first. */}
    <div className="flex basis-[300px] flex-wrap items-center justify-end gap-1.5 [&>*]:whitespace-nowrap">{actions}</div>
  </div>;
}
