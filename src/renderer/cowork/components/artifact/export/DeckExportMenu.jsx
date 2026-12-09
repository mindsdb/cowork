/*
 * A slide deck's Export button, in the place of ArtifactExportMenu and worn
 * like it. PDF opens the print dialog on the deck; PowerPoint and Google
 * Slides ask the agent for a copy in the deck's chat. The viewer owns the
 * copy's state, because it follows that chat: this button shows it, and the
 * message under it, with its one action (Download, Try again).
 */
import Ico from '../../Icons';
import { Button, Menu, Spinner } from '../../ui';
import { cn } from '../../../lib/cn';
import { useTranslation } from '../../../../lib/i18n';
import { DECK_EXPORT_LABEL_KEYS, isAgentDeckExport } from '../../../lib/deckExport';

/** @typedef {import('../../../lib/deckExport').DeckExportFormat} DeckExportFormat */
/**
 * @typedef {{
 *   tone: 'info' | 'error',
 *   text: string,
 *   actions?: Array<{ label: string, onClick: () => void, primary?: boolean, disabled?: boolean }>,
 * }} DeckExportNotice
 */

/**
 * @param {{
 *   formats: DeckExportFormat[],
 *   making: DeckExportFormat | null,
 *   chatBusy: boolean,
 *   notice: DeckExportNotice | null,
 *   onExport: (format: DeckExportFormat) => void,
 * }} props
 */
export function DeckExportMenu({ formats, making, chatBusy, notice, onExport }) {
  const { t } = useTranslation('artifacts');
  return (
    <div className="relative">
      <Menu
        ariaLabel={t('export.formatsAriaLabel')}
        align="end"
        width={220}
        trigger={
          <Button size="sm" disabled={!!making}>
            {making
              ? (<><Spinner style={{ color: 'currentColor' }} /> {t(making === 'google-slides' ? 'deckExport.makingGoogleSlides' : 'deckExport.makingPptx')}</>)
              : (<>{t('export.export')} <span className="inline-flex text-ink-3">{Ico.chevDown(14)}</span></>)}
          </Button>
        }
        items={formats.map((format) => {
          const agent = isAgentDeckExport(format);
          // A copy is a turn in the deck's chat, which runs one turn at a time.
          const waits = agent && chatBusy;
          return {
            key: format,
            label: t(DECK_EXPORT_LABEL_KEYS.get(format)),
            hint: agent ? t('deckExport.aboutAMinute') : undefined,
            disabled: waits,
            title: waits ? t('deckExport.waitForTask') : undefined,
            onClick: () => onExport(format),
          };
        })}
      />
      <div
        role="status"
        className={notice
          ? cn(
            'absolute right-0 top-[calc(100%+6px)] z-[5] w-max max-w-[280px]',
            'rounded-card-row bg-surface shadow-sh-popup px-3 py-2 font-body text-[12.5px] leading-snug',
            notice.tone === 'error' ? 'text-danger' : 'text-ink-2',
          )
          : undefined}
      >
        {notice?.text}
        {notice?.actions?.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {notice.actions.map((action) => (
              <Button
                key={action.label}
                size="sm"
                variant={action.primary ? 'primary' : undefined}
                disabled={action.disabled}
                title={action.disabled ? t('deckExport.waitForTask') : undefined}
                onClick={action.onClick}
              >
                {action.label}
              </Button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default DeckExportMenu;
