/*
 * One folder setting's row: Claude Code's memory folder and the worktrees
 * folder, each as the user's default on a Settings page and as one Project's
 * own in Project settings' Factory group. The row reads the setting, opens
 * the folder dialog, saves the folder picked or goes back to the default,
 * and says why a save was refused. Each caller gives its own read and write,
 * its words, and where the buttons sit.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

import { host } from '../../platform/host';
import Alert from '../components/ui/Alert';
import Button from '../components/ui/Button';
import { Section, SettingsGroup } from '../views/settings/settingsLayout';

/* Stands for the folder in a translated line: the line is translated whole,
   then the folder takes this mark's place in monospace. */
export const FOLDER_SLOT = '\uFFFC';

/* A translated line with `value` in FOLDER_SLOT's place, and the words after
   it dimmed, as "(the default)" is. */
export function slotted(line: string, value: ReactNode): ReactNode {
  const [before, after = ''] = line.split(FOLDER_SLOT);
  return <>{before}{value}{after && <span className="text-ink-3">{after}</span>}</>;
}

/* A folder setting as one scope sees it. */
export interface FolderSetting {
  /* The folder this scope names; null when it takes the default. */
  readonly own: string | null;
  /* The folder in effect: own, else the default's; null when neither names one. */
  readonly effective: string | null;
}

export interface FolderSettingLabels {
  readonly title: string;
  readonly detail: string;
  /* The settings group a Settings page's row sits in, when it has one of its own. */
  readonly group?: string;
  /* The folder line while this scope names its own folder, and while it
     takes the default's. Each holds FOLDER_SLOT where the folder goes. */
  readonly own: string;
  readonly inherited: string;
  /* The folder line while no folder is in effect. */
  readonly none: ReactNode;
  /* What the row says before the first read answers; it shows no folder line
     when absent. */
  readonly loading?: string;
  readonly readFailed: string;
  readonly retry: string;
  readonly change: string;
  /* Goes back to the default: Clear, or Use the default. */
  readonly reset: string;
  /* The folder dialog's title; the system's plain dialog when absent. */
  readonly pickTitle?: string;
  readonly saveFailed: string;
  /* When the folder dialog doesn't open; saveFailed when absent. */
  readonly pickFailed?: string;
}

interface FolderSettingRowProps {
  /* The setting, or null when the sidecar has no route for it. */
  read: (signal: AbortSignal) => Promise<FolderSetting | null>;
  /* Saves the folder picked, or with null goes back to the default, and
     answers the setting as saved. */
  write: (folder: string | null, signal: AbortSignal) => Promise<FolderSetting>;
  /* The message for a write the sidecar refused, or null to say saveFailed. */
  refusal?: (error: unknown) => string | null;
  /* Reads again each time this changes, as when another row saved the default. */
  revision?: number;
  labels: FolderSettingLabels;
  /* Where the buttons sit: at the row's right, or under the folder line. */
  actions: 'right' | 'below';
  /* A Settings page's row, or a row in Project settings' Factory group. A
     page's row with its buttons at the right draws Standards and learning's
     board: the folder beside the buttons, and Clear shown while there is
     nothing to clear. */
  place: 'page' | 'project';
  disabled?: boolean;
  /* Beside the title, such as Worktrees' "Always on". */
  tag?: ReactNode;
  /* Under a Settings page row's detail while this scope names its own folder. */
  ownNote?: ReactNode;
  /* Classes the row and its buttons add, for a page's own row styles. */
  className?: string;
  buttonClassName?: string;
}

/* The last change that failed: the folder dialog, or the save. */
type Issue = { readonly kind: 'pick' } | { readonly kind: 'save'; readonly error: unknown };

export function FolderSettingRow({
  read, write, refusal, revision = 0, labels, actions, place, disabled = false, tag, ownNote, className = '', buttonClassName,
}: FolderSettingRowProps) {
  const titleId = useId();
  /* undefined until the first read answers. */
  const [setting, setSetting] = useState<FolderSetting | null>();
  const [readFailed, setReadFailed] = useState(false);
  const [reads, setReads] = useState(0);
  const [issue, setIssue] = useState<Issue | null>(null);
  const [busy, setBusy] = useState(false);
  const operation = useRef<AbortController | null>(null);

  useEffect(() => () => operation.current?.abort(), []);
  useEffect(() => {
    const request = new AbortController();
    read(request.signal).then(value => {
      if (request.signal.aborted) return;
      setSetting(value);
      setReadFailed(false);
    }, () => { if (!request.signal.aborted) setReadFailed(true); });
    return () => request.abort();
  }, [read, revision, reads]);

  /* One change at a time. A cancelled dialog changes nothing, and a change
     whose row has gone sends nothing. */
  async function change(reset: boolean) {
    if (operation.current) return;
    const request = new AbortController();
    operation.current = request;
    setBusy(true);
    setIssue(null);
    try {
      let folder: string | null = null;
      if (!reset) {
        const picked = labels.pickTitle === undefined ? await host.pickCodeFolder() : await host.pickCodeFolder({ title: labels.pickTitle });
        if (picked.cancelled || request.signal.aborted) return;
        if (!picked.ok || !picked.path) {
          setIssue({ kind: 'pick' });
          return;
        }
        folder = picked.path;
      }
      const saved = await write(folder, request.signal);
      if (!request.signal.aborted) setSetting(saved);
    } catch (error) {
      if (!request.signal.aborted) setIssue({ kind: 'save', error });
    } finally {
      operation.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  const loaded = setting ?? null;
  const own = loaded?.own ?? null;
  const page = place === 'page';
  const message = issue && (issue.kind === 'pick'
    ? labels.pickFailed ?? labels.saveFailed
    : refusal?.(issue.error) ?? labels.saveFailed);
  const retry = () => setReads(count => count + 1);

  /* Each row keeps its own monospace size: a page's 12px, a Project row's
     11.5px under the folder line's buttons, and the line's own size beside
     them. */
  const pathClass = page ? 'font-mono text-[12px]' : actions === 'below' ? 'font-mono text-[11.5px]' : 'font-mono';

  function folderLine(): ReactNode {
    if (!loaded) return readFailed ? labels.readFailed : labels.loading ?? null;
    if (loaded.effective === null) return labels.none;
    return slotted(own === null ? labels.inherited : labels.own, <code className={pathClass}>{loaded.effective}</code>);
  }

  const changeButton = <Button size="sm" className={buttonClassName} disabled={disabled || busy || !loaded}
    onClick={() => void change(false)}>{labels.change}</Button>;

  /* Standards and learning's board: the folder and its two buttons in the
     page row's second column, and a notice across the row. The page's
     className sets the row's columns. */
  if (page && actions === 'right') {
    return <div role="group" aria-labelledby={titleId}
      className={'grid items-center border-0 border-b border-solid border-surface-2 py-[13px] last:border-0 ' + className}>
      <div className="min-w-0">
        <h3 id={titleId} className="m-0 text-[13.5px] font-semibold text-ink">{labels.title}</h3>
        <p className="m-0 mt-0.5 text-sm text-ink-3">{labels.detail}</p>
      </div>
      <div className="flex items-center justify-end gap-1.5">
        <span className="mr-1 min-w-0 truncate text-sm text-ink-3" role="status" title={loaded?.effective ?? undefined}>
          {loaded ? loaded.effective ?? labels.none : readFailed ? labels.readFailed : labels.loading}
        </span>
        {readFailed && !loaded
          ? <Button size="sm" className={buttonClassName} onClick={retry}>{labels.retry}</Button>
          : <>
            {changeButton}
            <Button size="sm" className={buttonClassName} disabled={disabled || busy || own === null} onClick={() => void change(true)}>
              {labels.reset}
            </Button>
          </>}
      </div>
      {message && <Alert variant="danger" role="alert" className="col-span-full mt-[12px]">{message}</Alert>}
    </div>;
  }

  const resetButton = own !== null && <Button size="sm" variant="subtle" className={buttonClassName} disabled={disabled || busy} onClick={() => void change(true)}>
    {labels.reset}
  </Button>;
  const retryButton = readFailed && !loaded && <Button size="sm" variant="subtle" onClick={retry}>{labels.retry}</Button>;
  const alert = message && <p role="alert"
    className={'m-0 ' + (actions === 'right' ? 'mt-1 text-xs text-danger' : page ? 'text-sm text-danger-text' : 'text-xs text-danger-text')}>{message}</p>;

  /* A Project's row with its buttons at the right: the folder line and any
     refusal under the row's text. */
  if (actions === 'right') {
    return <div role="group" aria-labelledby={titleId} className={'flex items-center justify-between gap-3 py-3 ' + className}>
      <div className="min-w-0">
        <strong id={titleId} className="font-body text-sm leading-6 text-ink">{labels.title}</strong>{tag}
        <p className="m-0 mt-1 text-xs text-ink-3">{labels.detail}</p>
        <p className="m-0 mt-1 break-all text-xs text-ink-3" role="status">{folderLine()}</p>
        {alert}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {retryButton}
        {resetButton}
        {changeButton}
      </div>
    </div>;
  }

  /* The buttons under the folder line, and any refusal under them. Before
     the first read answers the row shows no folder line, and after a failed
     one the failure and Retry. */
  const readError = readFailed && !loaded && <div className="flex items-center gap-2">
    <span role="alert" className="text-xs text-danger-text">{labels.readFailed}</span>
    {retryButton}
  </div>;
  const controls = loaded && <div className={'flex min-w-0 flex-col items-start ' + (page ? 'gap-2' : 'gap-1.5')}>
    <p className={'m-0 [overflow-wrap:anywhere] ' + (page ? 'text-[13px] leading-5 font-medium text-ink' : 'text-xs text-ink-2')}>{folderLine()}</p>
    <div className="flex flex-wrap items-center gap-1.5">
      {changeButton}
      {resetButton}
    </div>
    {alert}
  </div>;

  if (page) {
    /* A Settings page shows nothing until the first read answers, nothing
       when the sidecar has no route for the setting, and the failure alone
       when the first read fails, with the 14px a card keeps under it. */
    if (!loaded) return readError ? <div className="mb-3.5">{readError}</div> : null;
    const section = <Section title={labels.title} subtitle={labels.detail} notice={own !== null && ownNote}>
      {controls}
    </Section>;
    return labels.group === undefined ? section : <SettingsGroup title={labels.group}>{section}</SettingsGroup>;
  }
  return <div role="group" aria-labelledby={titleId} className={'py-3 ' + className}>
    <div className="flex items-center gap-2.5">
      <strong id={titleId} className="font-body text-sm leading-6 text-ink">{labels.title}</strong>
      {tag}
    </div>
    <p className="m-0 mt-1 text-xs text-ink-3">{labels.detail}</p>
    {(controls || readError) && <div className="mt-1.5">{controls || readError}</div>}
  </div>;
}
