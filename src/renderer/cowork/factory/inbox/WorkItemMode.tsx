/*
 * A work item's Manual / Auto switch, at the end of its page's title row
 * beside Remind me later, as the work item page's board draws it. A choice
 * PATCHes `{mode}` with the write the Properties card's Priority and Due use
 * (usePropertyEditor), which carries the window's proof. The switch shows
 * the mode asked for until the work item holds it, and goes back when the
 * write fails, whose line then shows under the title row with Retry when a
 * later try can work. A closed work item (done, dropped or combined) keeps
 * its mode, and the switch is off.
 */
import { useState } from 'react';
import { isOneOf, WORK_ITEM_MODES, type WorkItemMode } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { ToggleGroup } from '../../components/ui/ToggleGroup';
import type { WorkItemWithoutRepositories } from '../workItems';
import { isOpenWorkItem } from './inboxModel';
import { PropertyEditorFailure, usePropertyEditor, type PropertyEditor } from './WorkItemProperties';

export interface WorkItemModeControl {
  /* The mode the switch shows. */
  shown: WorkItemMode;
  disabled: boolean;
  choose: (mode: WorkItemMode) => void;
  editor: PropertyEditor;
}

export function useWorkItemMode(item: WorkItemWithoutRepositories): WorkItemModeControl {
  const editor = usePropertyEditor(item);
  const [asked, setAsked] = useState<WorkItemMode | null>(null);
  if (asked !== null && asked === item.mode) setAsked(null);
  function choose(mode: WorkItemMode) {
    if (mode === (asked ?? item.mode)) return;
    setAsked(mode);
    void editor.apply({ mode }).then(stored => { if (!stored) setAsked(null); });
  }
  return { shown: asked ?? item.mode, disabled: editor.busy || !isOpenWorkItem(item), choose, editor };
}

export function WorkItemModeSwitch({ control }: { control: WorkItemModeControl }) {
  const { t } = useTranslation('factoryInbox');
  return <ToggleGroup value={control.shown} disabled={control.disabled} aria-label={t('fields.mode')}
    onValueChange={value => { if (isOneOf(WORK_ITEM_MODES, value)) control.choose(value); }}
    options={WORK_ITEM_MODES.map(mode => ({ value: mode, label: t('modes.' + mode) }))} />;
}

/* The line under the title row: Auto's note while the switch shows Auto, and
   a failed switch's line. It always draws, so the title row keeps its place
   when either comes or goes. */
export function WorkItemModeLine({ control }: { control: WorkItemModeControl }) {
  const { t } = useTranslation('factoryInbox');
  return <div className="factory-wi-mode-line">
    {control.shown === 'auto' && <p className="factory-wi-mode-line__note">{t('workItemPage.mode.autoNote')}</p>}
    <PropertyEditorFailure editor={control.editor} />
  </div>;
}
