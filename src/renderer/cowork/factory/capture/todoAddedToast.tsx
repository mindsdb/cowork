/*
 * The toast after Capture adds a to-do: "To-do added: <title>", with Open,
 * which opens the to-do's page in the active pane, and Undo, which removes
 * the fresh to-do. The app's Toast takes one action, so both buttons sit in
 * the toast's description, each drawn as the toast's action is.
 */
import { useTranslation } from '../../../lib/i18n';
import { TOAST_ACTION_CLASS, useToastManager } from '../../components/ui/Toast';
import { forgetTodoStart } from '../start/todoStart';
import { deleteTodo, WorkItemRequestError, type WorkItemWithoutRepositories } from '../workItems';

function TodoAddedActions({ onOpen, onUndo }: { onOpen: () => void; onUndo: () => void }) {
  const { t } = useTranslation('factory');
  return <span className="factory-capture-toast">
    <button type="button" className={TOAST_ACTION_CLASS} onClick={onOpen}>{t('capture.toast.open')}</button>
    <button type="button" className={TOAST_ACTION_CLASS} onClick={onUndo}>{t('capture.toast.undo')}</button>
  </span>;
}

/** Shows the toast for an added to-do. `onOpenItem` opens a work item's page
    in the active pane, as a side bar row does. Undo also clears `storeKey`'s
    Start tab draft that would start the removed to-do. */
export function useTodoAddedToast(storeKey: string, onOpenItem: (id: string) => void): (item: WorkItemWithoutRepositories) => void {
  const { t } = useTranslation('factory');
  const toast = useToastManager();
  async function undo(item: WorkItemWithoutRepositories) {
    try {
      await deleteTodo(item.id);
      forgetTodoStart(storeKey, item.id);
    } catch (error) {
      /* The sidecar keeps a to-do that changed since Capture added it: one
         with an agent, a comment or an edited note, or one marked done or
         dropped. A second Undo would refuse too. */
      const kept = error instanceof WorkItemRequestError && error.code === 'not_removable';
      toast.add({ title: t(kept ? 'capture.toast.undoRefused' : 'capture.toast.undoFailed'), type: 'danger' });
    }
  }
  return item => {
    const id = 'factory-todo-added:' + item.id;
    toast.add({
      id,
      title: t('capture.toast.added', { title: item.title }),
      description: <TodoAddedActions
        onOpen={() => { toast.close(id); onOpenItem(item.id); }}
        onUndo={() => { toast.close(id); void undo(item); }} />,
    });
  };
}
