/*
 * ⇧C's quote: the text selected in Factory's view or its side bar, and where
 * it came from. An agent's Chat names its session on its root
 * (CHAT_SESSION_ATTRIBUTE and CHAT_AGENT_ATTRIBUTE), so a quote from it links
 * back to that session. The Library reader passes its own page and line
 * (trayReader.tsx), and a quote from anywhere else has no origin.
 */
import { TODO_TEXT_MAX, type WorkItemOrigin } from '../../../../shared/factory-contract';
import { sharedTranslator } from '../../../lib/i18n';
import { FACTORY_NAV, isFactoryField } from '../keys/factoryKeys';
import { capText } from './captureStore';

/** The attributes that name the session and the agent on an agent's Chat
    root. A Chat imports these names to set them, so a quote from it keeps
    its origin. */
export const CHAT_SESSION_ATTRIBUTE = 'data-session';
export const CHAT_AGENT_ATTRIBUTE = 'data-agent';

const t = sharedTranslator('factory');

export interface SelectionCapture {
  quote: string;
  origin: WorkItemOrigin | null;
  sourceLabel: string | null;
}

/** The selection's quote and origin, or null when nothing in Factory's view
    or its side bar is selected, or the selection starts in a field or a
    terminal. */
export function captureSelection(selection: Selection | null = window.getSelection()): SelectionCapture | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const quote = capText(selection.toString().trim(), TODO_TEXT_MAX);
  if (!quote) return null;
  const node = selection.anchorNode;
  const element = node instanceof Element ? node : node?.parentElement ?? null;
  if (!element || isFactoryField(element) || !element.closest(`[data-factory-key-view], ${FACTORY_NAV}`)) return null;
  const chat = element.closest(`[${CHAT_SESSION_ATTRIBUTE}][${CHAT_AGENT_ATTRIBUTE}]`);
  const sessionId = chat?.getAttribute(CHAT_SESSION_ATTRIBUTE);
  const agent = chat?.getAttribute(CHAT_AGENT_ATTRIBUTE);
  if (!sessionId || !agent) return { quote, origin: null, sourceLabel: null };
  return {
    quote,
    origin: { page_id: null, session_id: sessionId, url: null, line: null },
    sourceLabel: t('capture.source.chat', { agent }),
  };
}
