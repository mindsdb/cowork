/*
 * The one-line field over a to-do's Activity, which adds a comment with
 * Enter. The timeline under it shows the comments (useWorkItemHistory). A
 * failed add keeps the text, and so does a switch to another tab.
 */
import { useId, useRef, useState } from 'react';
import { WORK_ITEM_COMMENT_MAX } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { wellFormed } from '../../components/markdown/markdownEditorText';
import Input from '../../components/ui/Input';
import { addWorkItemComment } from '../workItems';

export interface TodoComment {
  readonly text: string;
  readonly setText: (text: string) => void;
  readonly sending: boolean;
  readonly failed: boolean;
  readonly add: () => Promise<void>;
}

/* The comment under way. The page holds it, since a switch to another tab
   unmounts the field. `onAdded` reads the history again, so the comment shows
   without waiting for the stream's frame. */
export function useTodoComment(id: string, onAdded: () => void): TodoComment {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);

  async function add() {
    const body = wellFormed(text.trim());
    if (!body || pending.current) return;
    pending.current = true;
    setSending(true);
    setFailed(false);
    try {
      await addWorkItemComment(id, body);
      setText('');
      onAdded();
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
      setSending(false);
    }
  }
  return { text, setText, sending, failed, add };
}

export function TodoCommentField({ comment }: { comment: TodoComment }) {
  const { t } = useTranslation('factoryInbox');
  const errorId = useId();
  const { text, setText, sending, failed, add } = comment;

  return <form className="factory-wi-comment" onSubmit={event => {
    event.preventDefault();
    void add();
  }}>
    <Input value={text} maxLength={WORK_ITEM_COMMENT_MAX} enterKeyHint="send"
      readOnly={sending} aria-busy={sending || undefined} aria-label={t('todo.addComment')} placeholder={t('todo.addComment')}
      aria-invalid={failed || undefined} aria-describedby={failed ? errorId : undefined}
      onChange={setText}
      onKeyDown={event => {
        /* The form's Enter adds; a held key or a composing one adds nothing. */
        if (event.key === 'Enter' && (event.repeat || event.nativeEvent.isComposing)) event.preventDefault();
      }} />
    {failed && <p id={errorId} role="alert" className="factory-wi-comment__error">{t('todo.commentFailed')}</p>}
  </form>;
}
