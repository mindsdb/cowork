/*
 * The Start box's Mode pill, after the kind pill and in its style: "Mode:
 * Manual" or "Mode: Auto", the mode the work item starts in, which also sets
 * the permission mode each of its Claude Code agents starts in. Its listbox,
 * as the Mode board draws it, is named and titled "Mode for this work item"
 * and says under each mode what it does. Its foot line says when the pick
 * stays for the project, and it describes the list. The Start box sends a
 * mode the user picked here with its first Start, and the sidecar sets it on
 * the work item before the first agent's go. The project keeps the pick only
 * while "Mode for new work items" in Settings is Manual. Its next work item
 * starts in Auto while that setting is Auto, else in the project's last pick,
 * else in its kind's mode, else in Manual.
 */
import { isOneOf, WORK_ITEM_MODES, type WorkItemMode } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Select from '../../components/ui/Select';

/* The Mode board's menu is 420px wide, and each mode's note wraps inside it. */
const MENU_WIDTH = 420;

export function ModePill({ mode, onChange }: { mode: WorkItemMode; onChange: (mode: WorkItemMode) => void }) {
  const { t } = useTranslation('factory');
  /* Each mode's name, as the work item page's Manual / Auto switch names it. */
  const name = (value: WorkItemMode) => t('modes.' + value, { ns: 'factoryInbox' });
  const pillText = (value: WorkItemMode) => t('startBox.mode.pill', { mode: name(value) });
  /* The menu hangs from the pill's left edge, as the Mode board draws it. */
  return <Select variant="pill" size="sm" className="factory-start__mode" showLabel={false} value={mode}
    ariaLabel={t('startBox.mode.menu')} menuLabel={<span className="factory-start__mode-heading">{t('startBox.mode.menu')}</span>} menuMinWidth={MENU_WIDTH} menuAlign="start"
    menuFooter={<div className="factory-start__mode-foot">{t('startBox.mode.foot')}</div>}
    onValueChange={value => { if (isOneOf(WORK_ITEM_MODES, value)) onChange(value); }}
    options={WORK_ITEM_MODES.map(value => ({
      value, label: name(value), triggerLabel: pillText(value),
      description: <span className="factory-start__mode-note">{t('startBox.mode.notes.' + value)}</span>,
    }))} />;
}
