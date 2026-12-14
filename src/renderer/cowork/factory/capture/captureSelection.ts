/*
 * ⇧C's quote: the text selected in Factory's view, and where it came from.
 * An agent's Chat names its session on its root (`data-session` and
 * `data-agent`), so a quote from it links back to that session. The Library
 * reader passes its own page and line (trayReader.tsx), and a quote from
 * anywhere else has no origin.
 */
import { TODO_TEXT_MAX, type WorkItemOrigin } from '../../../../shared/factory-contract';
import { sharedTranslator } from '../../../lib/i18n';
import { isFactoryField } from '../keys/factoryKeys';

const t = sharedTranslator('factory');

export interface SelectionCapture {
  quote: string;
  origin: WorkItemOrigin | null;
  sourceLabel: string | null;
}

/** The selection's quote and origin, or null when nothing in Factory's view
    is selected, or the selection starts in a field or a terminal. */
export function captureSelection(selection: Selection | null = window.getSelection()): SelectionCapture | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const quote = selection.toString().trim().slice(0, TODO_TEXT_MAX);
  if (!quote) return null;
  const node = selection.anchorNode;
  const element = node instanceof Element ? node : node?.parentElement ?? null;
  if (!element || isFactoryField(element) || !element.closest('[data-factory-key-view]')) return null;
  const chat = element.closest<HTMLElement>('[data-session][data-agent]');
  const sessionId = chat?.dataset.session;
  const agent = chat?.dataset.agent;
  if (!sessionId || !agent) return { quote, origin: null, sourceLabel: null };
  return {
    quote,
    origin: { page_id: null, session_id: sessionId, url: null, line: null },
    sourceLabel: t('capture.source.chat', { agent }),
  };
}
