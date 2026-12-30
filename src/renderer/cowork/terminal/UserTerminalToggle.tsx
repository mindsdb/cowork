import { Terminal as TerminalGlyph } from 'lucide-react';
import { useTranslation } from '../../lib/i18n';
import { Icon } from '../components/ui/Icon';
import Tooltip from '../components/ui/Tooltip';
import { isVisibleKeyTarget } from '../factory/keys/factoryKeys';
import { terminalPanel, useTerminalPanel } from './panelState';
import { terminalShortcut, terminalShortcutAria } from './terminalShortcut';

/* The side bar's Terminal button on screen, in its footer or on its
   collapsed rail, or null while the side bar shows neither. The panel gives
   it focus when it hides with no element to give focus back to. */
export function terminalToggleButton(): HTMLElement | null {
  const buttons = document.querySelectorAll<HTMLElement>('[data-user-terminal-toggle]');
  return Array.from(buttons).find(isVisibleKeyTarget) ?? null;
}

/* The side bar's Terminal button, in its footer or on its collapsed rail: it
   shows or hides the Terminal panel, as Cmd+J on a Mac and Ctrl+` elsewhere
   do. Its name stays the same,
   and aria-pressed says whether the panel shows. */
export function UserTerminalToggle({ rail = false }: { rail?: boolean }) {
  const { t } = useTranslation('factory');
  const { shown } = useTerminalPanel();
  const label = t('userTerminal.toggle', { shortcut: terminalShortcut('toggle') });
  return (
    <Tooltip content={label} side={rail ? 'right' : undefined}>
      <button
        type="button"
        data-user-terminal-toggle=""
        className={rail
          ? `icon-btn sidebar-rail__btn [-webkit-app-region:no-drag]${shown ? ' active' : ''}`
          : `anton-sidebar__footer-btn shrink-0 [-webkit-app-region:no-drag]${shown ? ' is-on' : ''}`}
        aria-label={label}
        aria-pressed={shown}
        aria-keyshortcuts={terminalShortcutAria('toggle')}
        onClick={() => terminalPanel.toggle()}
      >
        <Icon of={TerminalGlyph} size={rail ? 16 : 14} />
      </button>
    </Tooltip>
  );
}
