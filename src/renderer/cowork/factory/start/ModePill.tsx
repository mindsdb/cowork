/*
 * The Start box's Mode pill, after the kind pill and in its style: "Mode:
 * Manual" or "Mode: Auto", the mode the work item starts in. Its listbox, in
 * the kind menu's style, is titled "Mode for this work item" and says under
 * each mode what it does. The Start box sends a mode the user picked here with
 * its first Start, and the sidecar sets it on the work item before the first
 * agent's go.
 */
import { isOneOf, WORK_ITEM_MODES, type WorkItemMode } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Select from '../../components/ui/Select';

/* The board's menu is 340px wide, and each mode's note wraps inside it. */
const MENU_WIDTH = 340;

export function ModePill({ mode, onChange }: { mode: WorkItemMode; onChange: (mode: WorkItemMode) => void }) {
  const { t } = useTranslation('factory');
  /* Each mode's name, as the work item page's Manual / Auto switch names it. */
  const name = (value: WorkItemMode) => t('modes.' + value, { ns: 'factoryInbox' });
  const pillText = (value: WorkItemMode) => t('startBox.mode.pill', { mode: name(value) });
  /* The menu hangs from the pill's left edge, as the Mode board draws it. */
  return <Select variant="pill" size="sm" className="factory-start__mode" showLabel={false} value={mode}
    ariaLabel={t('startBox.mode.menu')} menuLabel={t('startBox.mode.menu')} menuMinWidth={MENU_WIDTH} menuAlign="start"
    onValueChange={value => { if (isOneOf(WORK_ITEM_MODES, value)) onChange(value); }}
    options={WORK_ITEM_MODES.map(value => ({
      value, label: name(value), triggerLabel: pillText(value),
      description: <span className="factory-start__mode-note">{t('startBox.mode.notes.' + value)}</span>,
    }))} />;
}
