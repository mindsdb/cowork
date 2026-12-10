import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { PageHeader } from '../../components/collection';
import Button from '../../components/ui/Button';
import Input from '../../components/ui/Input';
import { usePageAction } from '../keys/workItemActions';
import { patchWorkItem, type WorkItem } from '../workItems';

export function WorkItemTitle({ item, navigationActive, onSaved }: {
  item: WorkItem;
  navigationActive?: boolean;
  onSaved?: () => void;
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

  if (!editing) return <PageHeader title={
    <button type="button" ref={button} className="cursor-text break-words rounded-sm border-0 bg-transparent p-0 text-start text-inherit focus-visible:outline-accent"
      style={{ font: 'inherit' }} title={t('keys.rename') + ' (F2)'} aria-keyshortcuts="F2" onClick={open}>{item.title}</button>
  } />;
  return <PageHeader title={
    <Input ref={field} value={draft} readOnly={saving} aria-busy={saving} aria-label={t('page.title')} aria-describedby={hint}
      style={{ height: 44, fontSize: 22, fontWeight: 600, padding: '0 12px' }}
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
  } subtitle={<>
    <span id={hint}>{t('page.renameHint')}</span>
    {failed && <span role="alert" className="mt-1 flex items-center gap-2">
      {t('selection.failed', { titles: item.title })}
      <Button ref={retry} size="sm" variant="subtle" disabled={saving} onClick={() => { void save(); }}>{t('selection.retry')}</Button>
    </span>}
  </>} />;
}
