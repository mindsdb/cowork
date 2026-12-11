import Ico from './Icons';
import { ToggleGroup } from './ui/ToggleGroup';
import { useTranslation } from '../../lib/i18n';


export type WorkspaceMode = 'cowork' | 'code' | 'compare';

export function WorkspaceModeSwitch({
  value,
  onChange,
  codeTag,
  iconOnly = false,
  codeOffersDesktop = false,
  withCompare = false,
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
          if (next === 'cowork' || next === 'code' || (withCompare && next === 'compare')) onChange(next);
        }}
        aria-label={t('workspace.label')}
        className={codeTag ? 'workspace-mode-switch workspace-mode-switch--tagged' : 'workspace-mode-switch'}
        // A tag beside Code needs the room: in a 240px sidebar, Japanese only
        // fits on one line with tighter sides.
        itemPadding={iconOnly ? '5px 7px' : codeTag ? '5px 6px' : undefined}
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
        ] : [
          // Each label in its own span, so a narrow row can hide it and keep
          // the icon (the sidebar's head row); the aria-label names it then.
          { value: 'cowork', label: <span className="workspace-mode-switch__label">Cowork</span>, icon: Ico.mindsdb(14), 'aria-label': 'Cowork', tooltip: hints.cowork },
          {
            value: 'code',
            label: <span className="workspace-mode-switch__label">{t('workspaceMode.code')}{codeTag}</span>,
            icon: Ico.code(14),
            'aria-label': t('workspaceMode.code'),
            tooltip: hints.code,
          },
        ]}
      />
    </div>
  );
}

export default WorkspaceModeSwitch;
