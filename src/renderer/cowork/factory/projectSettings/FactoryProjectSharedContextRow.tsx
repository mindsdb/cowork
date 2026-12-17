import { CircleAlert } from 'lucide-react';
import { useEffect, useId, useRef, useState, type MutableRefObject } from 'react';

import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { Switch } from '../../components/ui/Switch';
import { readSharedContext, saveSharedContext, sharedContextFailure, type SharedContextFailure } from './sharedContext';

/* The row's read of the saved setting. */
type Loaded =
  | { readonly kind: 'loading' }
  | { readonly kind: 'unread'; readonly failure: SharedContextFailure }
  | { readonly kind: 'read'; readonly saved: boolean };

/* Where the row leaves its save while the switch differs from the saved
   setting, so the dialog's Save changes saves it. It answers whether the
   setting saved; a failure shows on the row, and the dialog stays open. */
export type PendingSharedContextSave = MutableRefObject<(() => Promise<boolean>) | null>;

/* The switch's unsaved position, or null while it shows the saved setting.
   The dialog holds it, so it outlives the row while the dialog hides behind
   a page it opened, as Kinds of work. */
export interface SharedContextDraft {
  readonly value: boolean | null;
  readonly set: (value: boolean | null) => void;
  readonly pendingSaveRef: PendingSharedContextSave;
}

/* A dialog's draft of the row. A draft belongs to one project, so another
   project starts with none. */
export function useSharedContextDraft(projectId: string | null): SharedContextDraft {
  const [draft, setDraft] = useState<{ projectId: string | null; value: boolean | null }>({ projectId, value: null });
  const pendingSaveRef: PendingSharedContextSave = useRef(null);
  const value = draft.projectId === projectId ? draft.value : null;
  return { value, set: (next) => setDraft({ projectId, value: next }), pendingSaveRef };
}

const LINE = 'm-0 mt-1 text-xs text-ink-3';

/*
 * The Shared context row in a project's Factory settings: a switch, on
 * until the person turns it off, that lets every agent of the project read
 * its README, Context and State pages and the other agents' notes and
 * findings. The dialog's Save changes saves a changed switch. A running
 * agent reads the setting at its next call, and an agent that starts while
 * it is on is told so. The switch stays off and disabled until the saved
 * setting is read.
 */
export function FactoryProjectSharedContextRow({ projectId, disabled, draft }: {
  projectId: string;
  disabled?: boolean;
  draft: SharedContextDraft;
}) {
  const { t } = useTranslation('factory');
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<SharedContextFailure | null>(null);
  const titleId = useId();
  const { pendingSaveRef } = draft;
  const leadId = useId();
  const problemId = useId();

  useEffect(() => {
    const controller = new AbortController();
    readSharedContext({ projectId, signal: controller.signal }).then(
      (answer) => { if (!controller.signal.aborted) setLoaded({ kind: 'read', saved: answer.enabled }); },
      (error: unknown) => { if (!controller.signal.aborted) setLoaded({ kind: 'unread', failure: sharedContextFailure(error) }); },
    );
    return () => controller.abort();
  }, [projectId, attempt]);

  const saved = loaded.kind === 'read' ? loaded.saved : null;
  const dirty = saved !== null && draft.value !== null && draft.value !== saved;

  const save = async (): Promise<boolean> => {
    if (draft.value === null) return true;
    setSaving(true);
    setProblem(null);
    try {
      const answer = await saveSharedContext({ projectId, enabled: draft.value });
      setLoaded({ kind: 'read', saved: answer.enabled });
      draft.set(null);
      return true;
    } catch (error) {
      setProblem(sharedContextFailure(error));
      return false;
    } finally {
      setSaving(false);
    }
  };

  /* After every render, so the dialog's Save always runs this render's save. */
  useEffect(() => {
    pendingSaveRef.current = dirty ? save : null;
    return () => { pendingSaveRef.current = null; };
  });

  let status = null;
  if (loaded.kind === 'loading') status = t('projectSettings.sharedContext.loading');
  else if (loaded.kind === 'unread') {
    status = loaded.failure === 'gone' ? t('projectSettings.notFound') : t('projectSettings.sharedContext.loadFailed');
  }
  const problemText = problem === 'gone' ? t('projectSettings.notFound')
    : problem === 'access' ? t('workPicks.accessError') : t('projectSettings.sharedContext.saveFailed');

  return <div className="flex items-center py-3" aria-labelledby={titleId} role="group">
    <div className="min-w-0 flex-1">
      <strong id={titleId} className="block font-body text-sm leading-6 text-ink">{t('projectSettings.sharedContext.title')}</strong>
      <p id={leadId} className={LINE}>{t('projectSettings.sharedContext.lead')}</p>
      {/* The live region stays in the document, so the read's progress and
          its failure are read out when they change. */}
      <div role="status">{status && <p className={LINE}>{status}</p>}</div>
      {problem && <p id={problemId} role="alert" className="m-0 mt-1 flex items-start gap-1.5 text-xs text-danger-text">
        <Icon of={CircleAlert} size={14} className="mt-px shrink-0" />
        <span>{problemText}</span>
      </p>}
    </div>
    {/* A switch needs only its own width, so the line beside it keeps the row's width. */}
    <div className="ml-4 flex shrink-0 items-center">
      {loaded.kind === 'unread' && loaded.failure !== 'gone' && <Button size="sm" variant="subtle" onClick={() => {
        setLoaded({ kind: 'loading' });
        setAttempt((value) => value + 1);
      }}>{t('startBox.retry')}</Button>}
      <Switch checked={draft.value ?? saved ?? false} disabled={disabled || saving || saved === null}
        aria-labelledby={titleId} aria-describedby={problem ? `${leadId} ${problemId}` : leadId}
        onCheckedChange={(next) => {
          setProblem(null);
          draft.set(next === saved ? null : next);
        }} />
    </div>
  </div>;
}
