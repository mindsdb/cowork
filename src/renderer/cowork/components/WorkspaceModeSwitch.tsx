import { Factory } from 'lucide-react';
import Ico from './Icons';
import { Icon } from './ui/Icon';
import { ToggleGroup } from './ui/ToggleGroup';
import { useTranslation } from '../../lib/i18n';


export type WorkspaceMode = 'cowork' | 'code' | 'compare' | 'factory';

// Icons only, each named by its tooltip and aria-label, in the sidebar's top
// row.
export function WorkspaceModeSwitch({
  value,
  onChange,
  codeOffersDesktop = false,
  withCompare = false,
  withCode = true,
  withFactory = false,
  factoryDot = false,
}: {
  value: WorkspaceMode;
  onChange: (value: WorkspaceMode) => void;
  /** Code only offers the desktop app here (the web build): say so on hover. */
  codeOffersDesktop?: boolean;
  /** A third option between them, Compare Models. */
  withCompare?: boolean;
  /** Code, unless this build can neither run it nor offer the desktop app. */
  withCode?: boolean;
  /** A last option, Factory. */
  withFactory?: boolean;
  /** Something in Factory waits on the user: an amber dot on the Factory option. */
  factoryDot?: boolean;
}) {
  const { t } = useTranslation('shell');
  // What each mode is for, on hover: the same whichever one is current.
  const hints = {
    cowork: t('workspaceMode.coworkHint'),
    code: codeOffersDesktop ? t('desktopOffer.code.title') : t('workspaceMode.codeHint'),
    compare: t('workspaceMode.compareHint'),
    factory: t('workspaceMode.factoryHint'),
  };
  // An option is named by its aria-label, which replaces its content, so the
  // waiting state goes into that name and the dot itself stays silent.
  const silentDot = factoryDot ? <span className="workspace-mode-switch__dot" aria-hidden="true" /> : null;
  return (
    <div className="workspace-mode-switcher">
      <ToggleGroup
        value={value}
        onValueChange={(next) => {
          if (
            next === 'cowork'
            || (withCode && next === 'code')
            || (withCompare && next === 'compare')
            || (withFactory && next === 'factory')
          ) onChange(next);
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
          ...(withFactory ? [{
            value: 'factory',
            label: null,
            icon: <span className="workspace-mode-switch__icon"><Icon of={Factory} size={16} />{silentDot}</span>,
            'aria-label': factoryDot ? t('workspaceMode.factoryWaitingName') : t('workspaceMode.factory'),
            tooltip: hints.factory,
          }] : []),
        ]}
      />
    </div>
  );
}

export default WorkspaceModeSwitch;
