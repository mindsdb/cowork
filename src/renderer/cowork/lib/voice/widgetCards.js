// ENG-5836 Phase 7: a widget the call's work made, as the card main shows in a floating window
// (src/main/voice-widgets.ts, nav op `widget_show`). Only the task's latest widget artifact (the
// `display: "widget"` piece the chat shows inline), never a deliverable or a document.

import { isWidgetArtifact } from '../artifactKinds';
import { latestInlineArtifactByKey, MESSAGE_CARD_SLOT } from '../inlineArtifactCards';

/** Whether the widget's name says diagram, else summary, else widget (the name first, then the request). */
function kindOf(text) {
  const s = String(text || '').toLowerCase();
  if (/\b(diagram|graph|chart|map)\b/.test(s)) return 'diagram';
  if (/\bsummar/.test(s)) return 'summary';
  return 'widget';
}

/**
 * The floating-widget card for a task's latest widget artifact, or null when it made none.
 * @param {{ id: string, title?: string, project_id?: string, messages?: Array }} task
 * @param {{ request?: string }} work
 */
export function widgetCardFor(task, work = {}) {
  const messages = task?.messages || [];
  let found = null;
  for (const { index, slot } of latestInlineArtifactByKey(messages).values()) {
    const m = messages[index];
    const card = slot === MESSAGE_CARD_SLOT ? m?.artifact : (m?.steps || []).find((s) => s?.id === slot)?.data;
    if (card && isWidgetArtifact(card) && (!found || index >= found.index)) found = { index, card };
  }
  if (!found) return null;
  const { card } = found;
  const path = card.canonicalPath || card.file_path || card.path || '';
  if (!path) return null;
  const title = card.title || card.name || '';
  return {
    card_id: `${task.id}:${path}`,
    goal_id: String(task.id),
    ...(task.project_id ? { project: String(task.project_id) } : {}),
    kind: kindOf(title) !== 'widget' ? kindOf(title) : kindOf(work.request),
    title,
    artifact: { path, ...(typeof card.mtime === 'number' ? { mtime: card.mtime } : {}), ...(card.draftUrl ? { draftUrl: card.draftUrl } : {}) },
  };
}
