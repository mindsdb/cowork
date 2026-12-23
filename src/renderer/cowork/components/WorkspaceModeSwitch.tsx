import Ico from './Icons';
import { ToggleGroup } from './ui/ToggleGroup';
import { useTranslation } from '../../lib/i18n';


export type WorkspaceMode = 'cowork' | 'code' | 'compare';

// Icons only, each named by its tooltip and aria-label, in the sidebar's top
// row.
export function WorkspaceModeSwitch({
  value,
  onChange,
  codeOffersDesktop = false,
  withCompare = false,
  withCode = true,
}: {
  value: WorkspaceMode;
  onChange: (value: WorkspaceMode) => void;
  /** Code only offers the desktop app here (the web build): say so on hover. */
  codeOffersDesktop?: boolean;
  /** A third option between them, Compare Models. */
  withCompare?: boolean;
  /** Code, unless this build can neither run it nor offer the desktop app. */
  withCode?: boolean;
}) {
  const { t } = useTranslation('shell');
  // What each mode is for, on hover: the same whichever one is current.
  const hints = {
    cowork: t('workspaceMode.coworkHint'),
    code: codeOffersDesktop ? t('desktopOffer.code.title') : t('workspaceMode.codeHint'),
    compare: t('workspaceMode.compareHint'),
  };
  return (
    <div className="workspace-mode-switcher">
      <ToggleGroup
        value={value}
        onValueChange={(next) => {
          if (next === 'cowork' || (withCode && next === 'code') || (withCompare && next === 'compare')) onChange(next);
        }}
        aria-label={t('workspace.label')}
        className="workspace-mode-switch"
        itemPadding="5px 7px"
        options={[
          { value: 'cowork', label: null, icon: Ico.mindsdb(16), 'aria-label': 'Cowork', tooltip: hints.cowork },
          ...(withCompare ? [{
            value: 'compare',
            label: null,
            icon: Ico.columns(16),
            'aria-label': t('sidebar.nav.compare'),
            tooltip: hints.compare,
          }] : []),
          ...(withCode ? [{ value: 'code', label: null, icon: Ico.code(16), 'aria-label': t('workspaceMode.code'), tooltip: hints.code }] : []),
        ]}
      />
    </div>
  );
}

export default WorkspaceModeSwitch;
