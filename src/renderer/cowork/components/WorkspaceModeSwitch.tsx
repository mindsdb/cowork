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
          {
            value: 'cowork',
            label: null,
            icon: Ico.mindsdb(16),
            'aria-label': 'Cowork',
            tooltip: value === 'cowork' ? 'Cowork' : t('workspaceMode.switchToCowork'),
          },
          ...(withCompare ? [{
            value: 'compare',
            label: null,
            icon: Ico.columns(16),
            'aria-label': t('sidebar.nav.compare'),
            tooltip: value === 'compare' ? t('sidebar.nav.compare') : t('workspaceMode.switchToCompare'),
          }] : []),
          {
            value: 'code',
            label: null,
            icon: Ico.code(16),
            'aria-label': t('workspaceMode.code'),
            tooltip: codeOffersDesktop
              ? t('desktopOffer.code.title')
              : value === 'code' ? t('workspaceMode.code') : t('workspaceMode.switchToCode'),
          },
        ] : [
          { value: 'cowork', label: 'Cowork', icon: Ico.mindsdb(14) },
          {
            value: 'code',
            label: codeTag ? <>{t('workspaceMode.code')}{codeTag}</> : t('workspaceMode.code'),
            icon: Ico.code(14),
          },
        ]}
      />
    </div>
  );
}

export default WorkspaceModeSwitch;
