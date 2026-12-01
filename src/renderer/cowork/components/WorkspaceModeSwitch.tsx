import Ico from './Icons';
import { ToggleGroup } from './ui/ToggleGroup';
import { useTranslation } from '../../lib/i18n';


export type WorkspaceMode = 'cowork' | 'code';

export function WorkspaceModeSwitch({
  value,
  onChange,
  codeTag,
  iconOnly = false,
  codeOffersDesktop = false,
}: {
  value: WorkspaceMode;
  onChange: (value: WorkspaceMode) => void;
  /** Shown after the Code label, e.g. where Code only opens an offer. */
  codeTag?: React.ReactNode;
  /** Icons only, each named by its tooltip (the collapsed sidebar's floating switch). */
  iconOnly?: boolean;
  /** Code only offers the desktop app here (the web build): say so on hover. */
  codeOffersDesktop?: boolean;
}) {
  const { t } = useTranslation('shell');
  return (
    <div className="workspace-mode-switcher">
      <ToggleGroup
        value={value}
        onValueChange={(next) => {
          if (next === 'cowork' || next === 'code') onChange(next);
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
