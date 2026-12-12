import { Factory } from 'lucide-react';
import Ico from './Icons';
import { Icon } from './ui/Icon';
import { ToggleGroup } from './ui/ToggleGroup';
import { useTranslation } from '../../lib/i18n';


export type WorkspaceMode = 'cowork' | 'code' | 'compare' | 'factory';

export function WorkspaceModeSwitch({
  value,
  onChange,
  codeTag,
  iconOnly = false,
  codeOffersDesktop = false,
  withCompare = false,
  withFactory = false,
  factoryDot = false,
}: {
  value: WorkspaceMode;
  onChange: (value: WorkspaceMode) => void;
  /** Shown after the Code label, e.g. where Code only opens an offer. */
  codeTag?: React.ReactNode;
  /** Icons only, each named by its tooltip (the collapsed sidebar's floating switch). */
  iconOnly?: boolean;
  /** Code only offers the desktop app here (the web build): say so on hover. */
  codeOffersDesktop?: boolean;
  /** A third option between them, Compare Models (ENG-4923; icon-only switch). */
  withCompare?: boolean;
  /** A last option, Factory, in both variants. */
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
  // The labeled option names the dot in its content. The icon-only option is
  // named by its aria-label, which replaces its content, so the waiting state
  // goes into that name and the dot itself stays silent.
  const dot = factoryDot
    ? <span className="workspace-mode-switch__dot" role="img" aria-label={t('workspaceMode.factoryWaiting')} />
    : null;
  const silentDot = factoryDot ? <span className="workspace-mode-switch__dot" aria-hidden="true" /> : null;
  // Three labeled options in a 240px sidebar need the same room as a tag beside Code.
  const tagged = Boolean(codeTag) || (withFactory && !iconOnly);
  return (
    <div className="workspace-mode-switcher">
      <ToggleGroup
        value={value}
        onValueChange={(next) => {
          if (
            next === 'cowork'
            || next === 'code'
            || (withCompare && next === 'compare')
            || (withFactory && next === 'factory')
          ) onChange(next);
        }}
        aria-label={t('workspace.label')}
        className={tagged ? 'workspace-mode-switch workspace-mode-switch--tagged' : 'workspace-mode-switch'}
        // A tag beside Code needs the room: in a 240px sidebar, Japanese only
        // fits on one line with tighter sides.
        itemPadding={iconOnly ? '5px 7px' : tagged ? '5px 6px' : undefined}
        options={iconOnly ? [
          { value: 'cowork', label: null, icon: Ico.mindsdb(16), 'aria-label': 'Cowork', tooltip: hints.cowork },
          ...(withCompare ? [{
            value: 'compare',
            label: null,
            icon: Ico.columns(16),
            'aria-label': t('sidebar.nav.compare'),
            tooltip: hints.compare,
          }] : []),
          { value: 'code', label: null, icon: Ico.code(16), 'aria-label': t('workspaceMode.code'), tooltip: hints.code },
          ...(withFactory ? [{
            value: 'factory',
            label: null,
            icon: <span className="workspace-mode-switch__icon"><Icon of={Factory} size={16} />{silentDot}</span>,
            'aria-label': factoryDot ? t('workspaceMode.factoryWaitingName') : t('workspaceMode.factory'),
            tooltip: hints.factory,
          }] : []),
        ] : [
          { value: 'cowork', label: 'Cowork', icon: Ico.mindsdb(14), tooltip: hints.cowork },
          {
            value: 'code',
            label: codeTag ? <>{t('workspaceMode.code')}{codeTag}</> : t('workspaceMode.code'),
            icon: Ico.code(14),
            tooltip: hints.code,
          },
          ...(withFactory ? [{
            value: 'factory',
            label: <span className="workspace-mode-switch__label">{t('workspaceMode.factory')}{dot}</span>,
            icon: <Icon of={Factory} size={14} />,
            tooltip: hints.factory,
          }] : []),
        ]}
      />
    </div>
  );
}

export default WorkspaceModeSwitch;
