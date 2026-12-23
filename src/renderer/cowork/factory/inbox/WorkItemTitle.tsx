import { useId, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Input from '../../components/ui/Input';
import { usePageAction } from '../keys/workItemActions';
import { patchWorkItem, type WorkItemWithoutRepositories } from '../workItems';

/* What the page's own controls ask of the title, such as the More menu's
   Rename, which works whether or not the page holds the keys. */
export interface WorkItemTitleHandle {
  rename: () => void;
}

export function WorkItemTitle({ item, navigationActive, onSaved, meta, actions, ref }: {
  item: WorkItemWithoutRepositories;
  navigationActive?: boolean;
  onSaved?: () => void;
  /* What follows the title in its row: the ticket and the state. They stay
     beside the field while the title is edited. */
  meta?: ReactNode;
  /* The buttons at the row's end, such as More, which stay there while the
     title is edited too. */
  actions?: ReactNode;
  ref?: Ref<WorkItemTitleHandle>;
}) {
  const { t } = useTranslation('factoryInbox');
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const pending = useRef(false);
  const hint = useId();
  const editing = draft !== null;

  function open() {
    setDraft(current => current ?? item.title);
  }
  usePageAction('rename', item.id, navigationActive, open);
  useImperativeHandle(ref, () => ({ rename: open }));
  useLayoutEffect(() => {
    if (editing) {
      field.current?.focus();
      field.current?.select();
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      button.current?.focus();
    }
  }, [editing]);

  function finish() {
    restoreFocus.current = field.current === document.activeElement || retry.current === document.activeElement;
    setFailed(false);
    setDraft(null);
  }

  async function save() {
    if (draft === null || pending.current) return;
    const title = draft.trim();
    if (!title || title === item.title) {
      finish();
      return;
    }
    pending.current = true;
    setSaving(true);
    try {
      await patchWorkItem(item.id, { title });
      finish();
      onSaved?.();
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  if (!editing) return <div className="factory-wi-title">
    <h1 className="factory-wi-title__heading">
      <button type="button" ref={button} className="factory-wi-title__name"
        title={`${item.title}\n${t('keys.rename')} (F2)`} aria-keyshortcuts="F2" onClick={open}>{item.title}</button>
    </h1>
    {meta}
    {actions && <span className="factory-wi-title__actions">{actions}</span>}
  </div>;
  /* R10-Edit-Line: the field and its hint in a column about 560px wide, with
     the ticket, the state and the buttons after it in the same row. */
  return <div className="factory-wi-title factory-wi-title--editing">
    <div className="factory-wi-title__field">
      <Input ref={field} value={draft} readOnly={saving} aria-busy={saving} aria-label={t('page.title')} aria-describedby={hint}
        style={{ height: 36, fontSize: 20, fontWeight: 600, padding: '0 10px' }}
        onChange={setDraft} onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          if (event.key === 'Escape' && !pending.current) {
            event.preventDefault();
            finish();
          } else if (event.key === 'Enter') {
            event.preventDefault();
            void save();
          }
        }} />
      <p className="factory-wi-title__hint">
        <span id={hint}>{t('page.renameHint')}</span>
        {failed && <span role="alert" className="mt-1 flex items-center gap-2">
          {t('selection.failed', { titles: item.title })}
          <Button ref={retry} size="sm" variant="subtle" disabled={saving} onClick={() => { void save(); }}>{t('selection.retry')}</Button>
        </span>}
      </p>
    </div>
    {meta}
    {actions && <span className="factory-wi-title__actions">{actions}</span>}
  </div>;
}
