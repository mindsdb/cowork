import { X } from 'lucide-react';
import { useId } from 'react';
import { userTerminalKey, type UserTerminalChord } from '../../../../shared/user-terminal-chords';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Kbd from '../../components/ui/Kbd';
import { Modal, ModalBody } from '../../components/ui/Modal';
import { modifierCap, usesMacShortcuts } from '../../lib/shortcutLabel';
import './factoryKeysSheet.css';

type KeyRow = readonly [label: string, ...keys: string[]];

interface KeyGroup {
  title: string;
  rows: readonly KeyRow[];
}

/* These are the Factory key reference, including shortcuts owned by other views. */
function keyColumns(): readonly (readonly KeyGroup[])[] {
  const mac = usesMacShortcuts();
  const mod = modifierCap('mod');
  const shift = modifierCap('shift');
  const control = modifierCap('control');
  const panelKeys = (chord: UserTerminalChord) => {
    const { key, shift: shifted } = userTerminalKey(chord, mac);
    return shifted ? [mod, shift, key] : [mod, key];
  };
  /* In a terminal off a Mac, Ctrl alone belongs to the program. */
  const terminalRows: readonly KeyRow[] = mac
    ? [['keys.leaveTerminal', mod, 'esc']]
    : [['keys.copyTerminal', mod, shift, 'C'], ['keys.leaveTerminal', mod, shift, 'esc']];
  return [
    [{
      title: 'keys.anywhere',
      rows: [
        ['keys.destinations', mod, '1', '2', '3'],
        ['keys.searchAll', mod, 'K'],
        ['keys.newWorkItem', mod, 'N'],
        ['keys.capture', 'C'],
        ['keys.captureText', shift, 'C'],
        ['keys.oldestAsk', 'A'],
        ['keys.hideSidebar', mod, 'B'],
        ['keys.showKeys', '?'],
      ],
    }, {
      /* A Library page takes these while its text has focus, in the reader and
         in the editor. ] works in the reader and in the page's right panel. */
      title: 'keys.reader',
      rows: [
        ['keys.highlight', mod, shift, 'H'],
        ['keys.note', mod, shift, 'N'],
        ['keys.captureText', mod, shift, 'C'],
        ['keys.togglePanel', ']'],
        ['keys.sendTray', mod, '↵'],
      ],
    }],
    [{
      title: 'keys.list',
      rows: [
        ['keys.move', 'J', 'K'],
        ['keys.open', '↵'],
        ['keys.selectMoving', shift, 'J'],
        ['keys.selectAll', mod, 'A'],
        ['keys.searchList', '/'],
        ['keys.close', 'E'],
        ['keys.drop', 'X'],
        ['keys.remind', 'Z'],
        ['selection.clear', 'esc'],
      ],
    }, {
      title: 'keys.tabs',
      rows: [
        ['keys.closeTab', mod, 'W'],
        ['keys.reopenTab', mod, shift, 'T'],
        ['keys.nextTab', control, 'Tab'],
        ['keys.previousTab', control, shift, 'Tab'],
      ],
    }],
    [
      {
        title: 'keys.item',
        rows: [
          ['keys.rename', 'F2'],
          ['fields.priority', 'P'],
          ['fields.due', 'D'],
          ['keys.close', 'E'],
          ['keys.drop', 'X'],
          ['keys.remind', 'Z'],
        ],
      },
      {
        title: 'keys.ask',
        rows: [
          ['keys.approve', mod, '↵'],
          ['keys.nextButton', 'Tab'],
          ['keys.dismissAsk', 'esc'],
        ],
      },
      {
        title: 'keys.historyTerminal',
        rows: [
          ['keys.back', mod, '['],
          ['keys.forward', mod, ']'],
          ['keys.toggleTerminal', ...panelKeys('toggle')],
          ['keys.newTerminal', ...panelKeys('new')],
          ...terminalRows,
        ],
      },
    ],
  ];
}

const sheetStyles = {
  backdrop: {
    background: 'light-dark(rgba(15, 16, 17, 0.28), rgba(4, 8, 16, 0.55))',
    backdropFilter: 'none',
    WebkitBackdropFilter: 'none',
  },
  popup: {
    background: 'var(--surface-2)',
    borderColor: 'var(--line-2)',
    boxShadow: '0 20px 60px light-dark(rgba(15, 16, 17, 0.18), rgba(0, 0, 0, 0.55))',
  },
};

interface FactoryKeysSheetProps {
  open: boolean;
  onClose: () => void;
}

export function FactoryKeysSheet({ open, onClose }: FactoryKeysSheetProps) {
  const { t } = useTranslation(['factoryInbox', 'shell']);
  const titleId = useId();
  return (
    <Modal open={open} onClose={onClose} labelledBy={titleId} size="lg" width="min(1000px, 94vw)" slotStyles={sheetStyles}>
      <header className="factory-keys-header">
        <h2 id={titleId} className="m-0 text-[17px] leading-normal font-semibold text-ink">{t('keys.title')}</h2>
        <Button icon size="sm" variant="subtle" onClick={onClose} aria-label={t('ui.modal.close', { ns: 'shell' })}>
          <X size={18} strokeWidth={1.8} aria-hidden="true" />
        </Button>
      </header>
      <ModalBody padding="0 24px 22px" background="var(--surface-2)">
        <div className="grid gap-[26px] md:grid-cols-3">
          {keyColumns().map(groups => (
            <div key={groups[0].title} className="min-w-0 space-y-4">
              {groups.map(({ title, rows }) => (
                <section key={title} aria-labelledby={`${titleId}-${title}`}>
                  <h3 id={`${titleId}-${title}`} className="m-0 mb-2 text-[12px] leading-normal font-semibold text-[var(--ink-3)]">
                    {t(title)}
                  </h3>
                  <dl className="m-0">
                    {rows.map(([label, ...keys]) => (
                      <div key={label} className="flex items-center justify-between gap-2.5 border-0 border-b border-solid border-[var(--surface-3)] py-[5px] text-[13px] leading-normal text-[var(--ink)]">
                        <dt>{t(label)}</dt>
                        <dd className="m-0 flex shrink-0 gap-1">
                          {keys.map(key => <Kbd key={key} className="factory-keycap">{key === 'click' ? t('keys.click') : key}</Kbd>)}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}
            </div>
          ))}
        </div>
      </ModalBody>
    </Modal>
  );
}
