/* CitationChip — a [n] in an answer that rests on a web search (ENG-6076),
   drawn as a small superscript chip. MarkdownContent renders one for each
   citation remarkCitations placed, only when the turn has web sources and n
   names one of them.

   Hovering it with a mouse, focusing it, or a tap shows the card it cites in
   a popover: the site, the quoted passage and "Open ↗", which opens the page
   in a new tab. Escape or a press outside closes it. Like FigureMark, the
   chip is a plain button and mounts its popover only while it is open. */

import { useEffect, useId, useRef, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { OutsidePressLayer } from '../ui';
import { tokenDelay } from '../ui/Tooltip';
import { SourceFavicon } from '../thinking/EvidencePanel';
import { isSafeExternalHref, openMarkdownHref } from './markdownLinks';
import { useTranslation } from '../../../lib/i18n';

/* How long the popover stays after the pointer leaves the chip, so the
   pointer can cross onto the popover (and its link) without it closing. */
const HOVER_CLOSE_GRACE_MS = 160;

/** @param {{ source: import('../../lib/webSources').WebSource }} props */
export function CitationChip({ source }) {
  const { t } = useTranslation('chat');
  // 'hover' while a mouse rests on it, 'press' after a click or tap.
  const [openedBy, setOpenedBy] = useState(/** @type {null | 'hover' | 'press'} */ (null));
  const buttonRef = useRef(/** @type {HTMLButtonElement | null} */ (null));
  const timer = useRef(/** @type {ReturnType<typeof setTimeout> | null} */ (null));
  const popupId = useId();
  const clear = () => {
    if (timer.current != null) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  const later = (ms, next) => {
    clear();
    timer.current = setTimeout(() => setOpenedBy(next), ms);
  };
  const open = openedBy != null;
  const close = () => { clear(); setOpenedBy(null); };
  const hoverIn = (event) => {
    if (event.pointerType !== 'mouse' || openedBy === 'press') return;
    if (openedBy === 'hover') clear();
    else later(tokenDelay(), 'hover');
  };
  const hoverOut = (event) => {
    if (event.pointerType !== 'mouse' || openedBy === 'press') return;
    later(HOVER_CLOSE_GRACE_MS, null);
  };
  const canOpen = isSafeExternalHref(source.url);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="anton-cite"
        data-testid="citation-chip"
        data-popup-open={open ? '' : undefined}
        aria-label={t('evidence.citationLabel', { n: source.n, site: source.site })}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popupId : undefined}
        onClick={() => { clear(); setOpenedBy(openedBy === 'press' ? null : 'press'); }}
        onPointerEnter={hoverIn}
        onPointerLeave={hoverOut}
      >
        {source.n}
      </button>
      {openedBy === 'press' && (
        <OutsidePressLayer onPress={close} zIndex={89} />
      )}
      {open && (
        <Popover.Root open onOpenChange={(next) => { if (!next) close(); }}>
          <Popover.Portal>
            <Popover.Positioner
              anchor={buttonRef}
              side="top"
              align="center"
              sideOffset={6}
              collisionPadding={12}
              style={{ zIndex: 90 }}
            >
              <Popover.Popup
                id={popupId}
                initialFocus={openedBy === 'press' ? undefined : false}
                finalFocus={openedBy === 'press' ? buttonRef : false}
                data-testid="citation-popover"
                onPointerEnter={(event) => { if (event.pointerType === 'mouse') clear(); }}
                onPointerLeave={hoverOut}
                className="flex flex-col gap-1.5 rounded-[14px] bg-surface px-3.5 py-3 font-body shadow-sh-popup outline-none"
                style={{ width: 'max-content', maxWidth: 'min(360px, 92vw)' }}
              >
                <Popover.Title className="m-0 flex min-w-0 items-center gap-1.5 text-xs font-normal text-ink-3">
                  <SourceFavicon icon={source.icon} />
                  <span className="min-w-0 truncate text-ink-2">{source.site}</span>
                  {source.title && source.quote && <span className="min-w-0 truncate text-ink-4">· {source.title}</span>}
                </Popover.Title>
                {(source.quote || source.title) && (
                  <p className="m-0 text-13 leading-normal text-ink">
                    {source.quote ? t('evidence.quote', { quote: source.quote }) : source.title}
                  </p>
                )}
                {canOpen && (
                  <a
                    href={source.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="self-end rounded-sm text-13 text-accent underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    onClick={(e) => {
                      e.preventDefault();
                      close();
                      openMarkdownHref(source.url);
                    }}
                  >
                    {t('evidence.open')}
                    <span className="sr-only">{t('figure.opensInNewWindow')}</span>
                  </a>
                )}
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      )}
    </>
  );
}
