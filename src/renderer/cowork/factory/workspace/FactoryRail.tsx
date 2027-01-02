import { Search } from 'lucide-react';

import { useTranslation } from '../../../lib/i18n';
import { Icon } from '../../components/ui/Icon';
import Tooltip from '../../components/ui/Tooltip';
import { shortcut, usesMacShortcuts } from '../../lib/shortcutLabel';
import { START_WORK_GLYPH, rowButtonProps, startWorkAriaShortcut, useFactoryRows, useRowTooltip, useStartWorkName } from './FactorySideBar';
import type { FactoryRailProps } from './types';
import './factory-workspace.css';

const RAIL_BUTTON = 'icon-btn sidebar-rail__btn factory-rail__btn [-webkit-app-region:no-drag]';

/** The collapsed side bar: New work item, search, then the same rows as icon
    buttons, named by their tooltips. Search is the expanded header's
    magnifier, which the rail would otherwise hide. A row shows its dot and
    no number; its accessible name keeps the count. */
export function FactoryRail(props: FactoryRailProps) {
  const { t } = useTranslation('factory');
  const rows = useFactoryRows(props);
  const notOnBuild = useRowTooltip();
  const startName = useStartWorkName();
  const { onStartWork, onOpenSearch } = props;
  return (
    <div className="factory-rail" role="group" aria-label={t('workspace.label')}>
      {onStartWork && (
        <Tooltip content={startName} side="right">
          <button
            type="button"
            className={`${RAIL_BUTTON} sidebar-rail__btn--primary`}
            onClick={onStartWork}
            aria-label={startName}
            aria-keyshortcuts={startWorkAriaShortcut()}
          >
            <Icon of={START_WORK_GLYPH} size={16} />
          </button>
        </Tooltip>
      )}
      {onOpenSearch && (
        <Tooltip content={t('workspace.searchTitle', { shortcut: shortcut('K') })} side="right">
          <button
            type="button"
            className={RAIL_BUTTON}
            onClick={onOpenSearch}
            aria-label={t('workspace.search')}
            aria-keyshortcuts={`${usesMacShortcuts() ? 'Meta' : 'Control'}+K`}
          >
            <Icon of={Search} size={16} />
          </button>
        </Tooltip>
      )}
      {rows.map((item) => (
        <Tooltip key={item.row} content={notOnBuild(item) ?? item.label} side="right">
          <button
            {...rowButtonProps(item)}
            className={`${RAIL_BUTTON}${item.current ? ' active' : ''}`}
          >
            <Icon of={item.glyph} size={16} />
            {item.dot && <span aria-hidden="true" className={`factory-dot factory-dot--${item.dot} factory-rail__dot`} />}
          </button>
        </Tooltip>
      ))}
    </div>
  );
}

export default FactoryRail;
