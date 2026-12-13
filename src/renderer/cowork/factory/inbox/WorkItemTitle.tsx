import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Input from '../../components/ui/Input';
import { usePageAction } from '../keys/workItemActions';
import { patchWorkItem, type WorkItem } from '../workItems';

export function WorkItemTitle({ item, navigationActive, onSaved, meta }: {
  item: WorkItem;
  navigationActive?: boolean;
  onSaved?: () => void;
  /* What follows the title in its row: the ticket, the agent count and the
     state. The field takes the row while the title is edited. */
  meta?: ReactNode;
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
        title={t('keys.rename') + ' (F2)'} aria-keyshortcuts="F2" onClick={open}>{item.title}</button>
    </h1>
    {meta}
  </div>;
  return <div className="factory-wi-title factory-wi-title--editing">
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
  </div>;
}
