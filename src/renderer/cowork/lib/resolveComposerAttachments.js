import i18n from '../../lib/i18n';
import { uploadAttachments } from '../api';

export function isPendingFileAttachment(a) {
  return !!(a && a.pendingFile instanceof File);
}

// Google-Drive-picked files aren't uploaded bytes — the agent reads them
// directly via the connector's persisted `_picked_files` grant (see
// cowork-server's harness integration_guidance), independent of any one
// message. The chip is a visual confirmation only, so it must never be
// resolved to an upload or sent as a real attachment id. Notion pages work the
// same way: the agent reads them with its notion-fetch tool.
export function isReferenceOnlyAttachment(a) {
  return !!(a && (a.source === 'gdrive' || a.source === 'notion'));
}

export async function resolveComposerAttachmentsForSend(projectName, sessionId, attachments) {
  const list = Array.isArray(attachments) ? attachments : [];
  const pending = list.filter(isPendingFileAttachment);
  const reference = list.filter(isReferenceOnlyAttachment);
  const rest = list.filter((a) => !isPendingFileAttachment(a) && !isReferenceOnlyAttachment(a));
  if (pending.length) {
    if (!projectName || !sessionId) {
      throw new Error(i18n.t('attachments.needSavedConversation', { ns: 'app' }));
    }
    if (String(sessionId).startsWith('tmp-')) {
      throw new Error(i18n.t('attachments.waitForStart', { ns: 'app' }));
    }
  }
  let uploaded = [];
  if (pending.length) {
    const files = pending.map((p) => p.pendingFile);
    uploaded = await uploadAttachments(files, { projectName, sessionId });
  }
  // `reference` chips ride along for display (so the sent message's chat
  // history still shows which Drive files were relevant) but are excluded
  // from attachmentIds — there is no backend attachment record for them.
  const resolved = [...rest, ...uploaded];
  const merged = [...resolved, ...reference];
  return { merged, attachmentIds: resolved.map((x) => x.id), reference };
}
