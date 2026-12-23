/*
 * A slide deck's export menu, and the message a copy leaves. One list of
 * rows (deckMenuItems), opened three ways: Export (in the Share dialog, or
 * in the header where there is no Share button), Web's download menu, and
 * Desktop's Open menu. Each row says its format's state and what a click
 * does: HTML page Download, PDF Save, PowerPoint and Google Slides Make,
 * Making…, Ready, Didn't finish or Connect. The viewer owns the copy's
 * state (useDeckExport), because it follows the deck's chat.
 */
import { useEffect, useRef } from 'react';
import Ico from '../../Icons';
import { Alert, Button, Menu, Spinner } from '../../ui';
import { useToastManager } from '../../ui/Toast';
import { IconButton } from '../ArtifactViewerIconButton';
import { cn } from '../../../lib/cn';
import { useTranslation } from '../../../../lib/i18n';
import { DECK_EXPORT_LABEL_KEYS } from '../../../lib/deckExport';

/** @typedef {import('../../../lib/deckExport').DeckExportFormat} DeckExportFormat */
/** @typedef {import('./useDeckExport').DeckExportEntry} DeckExportEntry */
/** @typedef {import('./useDeckExport').DeckRow} DeckRow */
/**
 * @typedef {{
 *   tone: 'info' | 'success' | 'error',
 *   text: string,
 *   busy?: boolean,
 *   actions?: Array<{ label: string, onClick: () => void, primary?: boolean, disabled?: boolean }>,
 *   key?: string,
 *   immediate?: boolean,
 *   entry?: DeckExportEntry | null,
 *   autoHides?: boolean,
 * }} DeckExportNotice
 * @typedef {{
 *   rows: DeckRow[],
 *   making: DeckExportFormat | null,
 *   edited?: boolean,
 *   viewOnly?: boolean,
 *   notice: DeckExportNotice | null,
 *   dismissNotice?: () => void,
 *   dismissImmediate?: () => void,
 *   onExport: (format: DeckExportFormat, entry: DeckExportEntry) => void,
 * }} DeckExport
 */

/** How long a message without a button stays once it is on screen. */
const NOTICE_MS = 6_000;

/** The menu width every way in shares, wide enough for a row's state and action. */
export const DECK_MENU_WIDTH = 320;

/** A row's state and action, as the menu shows them on the right. */
function RowEnd({ status, action, tone = 'muted', spin = false }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      {spin && <Spinner style={{ color: 'currentColor' }} />}
      <span className={cn(tone === 'ready' && 'text-accent', tone === 'error' && 'text-danger')}>{status}</span>
      {action && <span className="font-semibold text-ink">{action}</span>}
    </span>
  );
}

/**
 * The deck's rows as Menu items, for any of its ways in.
 *
 * @param {{
 *   deck: DeckExport,
 *   t: (key: string, vars?: object) => string,
 *   entry: DeckExportEntry,
 *   html?: { onDownload: (exportFrom?: string) => void } | null,
 * }} opts
 */
export function deckMenuItems({ deck, t, entry, html = null }) {
  const label = (format) => t(DECK_EXPORT_LABEL_KEYS.get(format));
  const items = [];
  if (html) {
    items.push({
      key: 'html',
      label: t('deckExport.htmlPage'),
      hint: <RowEnd status={t('deckExport.now')} action={t('deckExport.download')} />,
      onClick: () => html.onDownload(entry),
    });
  }
  let agentRows = 0;
  for (const row of deck.rows) {
    const { format, state } = row;
    const item = { key: format, label: label(format), onClick: () => deck.onExport(format, entry) };
    if (state === 'instant') {
      items.push({ ...item, hint: <RowEnd status={t('deckExport.instant')} action={t('deckExport.save')} /> });
      continue;
    }
    // The copies sit apart from what saves at once.
    if (agentRows === 0) items.push({ key: 'copies', divider: true });
    agentRows += 1;
    if (state === 'making') {
      items.push({ ...item, disabled: true, hint: <RowEnd status={t('deckExport.making')} spin /> });
    } else if (state === 'waiting') {
      const first = deck.making ? label(deck.making) : '';
      items.push({ ...item, disabled: true, hint: <RowEnd status={t('deckExport.after', { format: first })} /> });
    } else if (state === 'ready') {
      const action = format === 'google-slides' ? t('deckExport.open') : t('deckExport.download');
      items.push({ ...item, hint: <RowEnd status={t('deckExport.ready')} action={action} tone="ready" /> });
    } else if (state === 'failed') {
      items.push({ ...item, hint: <RowEnd status={t('deckExport.notFinished')} action={t('deckExport.tryAgain')} tone="error" /> });
    } else if (state === 'nodrive') {
      items.push({ ...item, hint: <RowEnd status={t('deckExport.needsDrive')} action={t('deckExport.connect')} /> });
    } else if (state === 'busy') {
      // A copy is a turn in the deck's chat, which runs one turn at a time.
      items.push({
        ...item, disabled: true, title: t('deckExport.waitForTask'),
        // The reason a screen reader hears: a title is only a delayed hint there.
        aria: { 'aria-label': `${item.label}, ${t('deckExport.waitForTask')}` },
        hint: <RowEnd status={t('deckExport.aboutAMinute')} action={t('deckExport.make')} />,
      });
    } else {
      items.push({ ...item, hint: <RowEnd status={t('deckExport.aboutAMinute')} action={t('deckExport.make')} /> });
    }
  }
  const foot = deck.viewOnly ? t('deckExport.viewOnlyNote') : deck.edited ? t('deckExport.editedNote') : '';
  if (foot) {
    items.push({ key: 'foot-divider', divider: true });
    items.push({
      key: 'foot',
      // As wide as the menu less its padding: the menu grows to fit a line it can't wrap.
      heading: (
        <span className="block whitespace-normal font-body text-sm leading-snug text-ink-3" style={{ maxWidth: DECK_MENU_WIDTH - 28 }}>
          {foot}
        </span>
      ),
    });
  }
  return items;
}

/**
 * The message a copy leaves: what happened, its buttons, and a close button.
 * A row of its own in the Share dialog, under the title, so it never covers
 * the people list.
 *
 * @param {{ notice: DeckExportNotice | null, onClose?: () => void, className?: string }} props
 */
export function DeckExportResult({ notice, onClose, className }) {
  const { t } = useTranslation('artifacts');
  // Counted from when it is on screen: a copy that finishes while Share is
  // closed keeps its message until Share is opened and it has been seen.
  const autoHides = !!notice?.autoHides && !!onClose;
  useEffect(() => {
    if (!autoHides) return undefined;
    const timer = window.setTimeout(onClose, NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice?.key, autoHides, onClose]);
  if (!notice) return null;
  const variant = notice.tone === 'error' ? 'danger' : notice.tone === 'success' ? 'success' : 'info';
  return (
    <Alert
      role="status"
      variant={variant}
      className={className}
      data-testid="deck-export-result"
      icon={notice.busy ? <Spinner style={{ color: 'currentColor' }} /> : undefined}
      actions={notice.actions?.length > 0 ? (
        <div className="flex w-full flex-wrap justify-end gap-2">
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
      ) : null}
    >
      <div className="flex items-start gap-2">
        <span className="min-w-0 flex-1">{notice.text}</span>
        {onClose && (
          <IconButton aria-label={t('deckExport.closeMessage')} onClick={onClose} style={{ marginTop: -4, marginRight: -6 }}>
            {Ico.close(14)}
          </IconButton>
        )}
      </div>
    </Alert>
  );
}

/**
 * Export: the deck's menu behind a button that shows a copy being made.
 * Where there is no Share dialog to carry the message (`withResult`), it
 * shows under the button, with its close button.
 *
 * @param {{ deck: DeckExport, entry: DeckExportEntry, html?: { onDownload: (exportFrom?: string) => void } | null, withResult?: boolean }} props
 */
export function DeckExportMenu({ deck, entry, html = null, withResult = false }) {
  const { t } = useTranslation('artifacts');
  const { making } = deck;
  return (
    <div className="relative">
      <Menu
        ariaLabel={t('export.formatsAriaLabel')}
        align="end"
        width={DECK_MENU_WIDTH}
        trigger={
          <Button size="sm">
            {making
              ? (<><Spinner style={{ color: 'currentColor' }} /> {t(making === 'google-slides' ? 'deckExport.makingGoogleSlides' : 'deckExport.makingPptx')}</>)
              : (<>{t('export.export')} <span className="inline-flex text-ink-3">{Ico.chevDown(14)}</span></>)}
          </Button>
        }
        items={deckMenuItems({ deck, t, entry, html })}
      />
      {withResult && deck.notice && (
        <div className="absolute right-0 top-[calc(100%+6px)] z-[5] w-[300px] shadow-sh-popup">
          <DeckExportResult notice={deck.notice} onClose={deck.dismissNotice} />
        </div>
      )}
    </div>
  );
}

/**
 * Web's download button on a deck: the same rows, opened from the download
 * icon, which carries a ▾ only here.
 *
 * @param {{ deck: DeckExport, html?: { onDownload: (exportFrom?: string) => void } | null }} props
 */
export function DeckDownloadMenu({ deck, html = null }) {
  const { t } = useTranslation('artifacts');
  return (
    <Menu
      ariaLabel={t('deckExport.downloadOptions')}
      align="end"
      width={DECK_MENU_WIDTH}
      trigger={
        <IconButton
          aria-label={t('deckExport.downloadOptions')}
          style={{ width: 'auto', padding: '0 6px', display: 'inline-flex', alignItems: 'center', gap: 2 }}
        >
          {deck.making ? <Spinner style={{ color: 'currentColor' }} /> : Ico.download(16)}
          <span className="inline-flex text-ink-3">{Ico.chevDown(12)}</span>
        </IconButton>
      }
      items={deckMenuItems({ deck, t, entry: 'download_menu', html })}
    />
  );
}

/** The ways in that sit outside the Share dialog, where its row can't be seen. */
const MENUS_OUTSIDE_SHARE = new Set(['download_menu', 'open_menu']);

/**
 * What a click in the Web download menu or Desktop's Open menu answers at
 * once (can't print yet, couldn't start, not saved, Drive), as a toast where
 * the click was. A finished copy's message still waits in the Share dialog.
 *
 * @param {{ deck: DeckExport }} props
 */
export function DeckMenuToasts({ deck }) {
  const toasts = useToastManager();
  const shown = useRef('');
  const { notice, dismissImmediate } = deck;
  useEffect(() => {
    if (!notice?.immediate || !notice.key || !MENUS_OUTSIDE_SHARE.has(notice.entry || '')) return;
    if (shown.current === notice.key) return;
    shown.current = notice.key;
    const primary = notice.actions?.find((action) => action.primary && !action.disabled);
    toasts.add({
      title: notice.text,
      type: notice.tone === 'error' ? 'danger' : notice.tone === 'success' ? 'success' : undefined,
      ...(primary ? { actionProps: { children: primary.label, onClick: primary.onClick } } : {}),
    });
    dismissImmediate?.();
  }, [notice, dismissImmediate, toasts]);
  return null;
}

export default DeckExportMenu;
