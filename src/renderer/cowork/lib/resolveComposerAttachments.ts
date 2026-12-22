// Turns a composer draft's attachments into what a send carries: pending
// files are uploaded, and the turn's `attachment_ids` keep the draft's order.
//
// The order is a contract (ENG-5498): cowork-server labels the turn's images
// by their position in `attachment_ids`, counting image/* files only, and the
// composer wrote `[image N]` into the text by the same count (lib/imageRefs).
// So every attachment keeps its draft position, whether it was uploaded now or
// already had an id, and however the upload answers.
import i18n from '../../lib/i18n';
import { uploadAttachments } from '../api';

type Attachment = { id?: string; pendingFile?: File; source?: string };

export function isPendingFileAttachment(a: Attachment): a is Attachment & { pendingFile: File } {
  return !!(a && a.pendingFile instanceof File);
}

// Google-Drive-picked files aren't uploaded bytes — the agent reads them
// directly via the connector's persisted `_picked_files` grant (see
// cowork-server's harness integration_guidance), independent of any one
// message. The chip is a visual confirmation only, so it must never be
// resolved to an upload or sent as a real attachment id. Notion pages work the
// same way: the agent reads them with its notion-fetch tool.
export function isReferenceOnlyAttachment(a: Attachment) {
  return !!(a && (a.source === 'gdrive' || a.source === 'notion'));
}

const tApp = (key: string, vars?: Record<string, unknown>) => i18n.t(key, { ns: 'app', ...vars });

export async function resolveComposerAttachmentsForSend(
  projectName: string | null, sessionId: string | null, attachments: Attachment[],
) {
  const list = Array.isArray(attachments) ? attachments : [];
  const pending = list.filter(isPendingFileAttachment);
  if (pending.length) {
    if (!projectName || !sessionId) {
      throw new Error(tApp('attachments.needSavedConversation'));
    }
    if (String(sessionId).startsWith('tmp-')) {
      throw new Error(tApp('attachments.waitForStart'));
    }
  }
  let uploadedFor = new Map<Attachment, Attachment>();
  let extra: Attachment[] = [];
  if (pending.length) {
    const files = pending.map((p) => p.pendingFile);
    const uploaded = await uploadAttachments(files, { projectName, sessionId });
    // One request: the server saves its files in order and answers in that
    // order, so the answer's position is the file's.
    const answers: Attachment[] = Array.isArray(uploaded) ? uploaded : [];
    uploadedFor = new Map(pending.map((p, i) => [p, answers[i]]));
    extra = answers.slice(pending.length);
  }
  // `reference` chips ride along for display (so the sent message's chat
  // history still shows which Drive files were relevant) but are excluded
  // from attachmentIds — there is no backend attachment record for them.
  const reference = list.filter(isReferenceOnlyAttachment);
  const resolved = list
    .filter((a) => !isReferenceOnlyAttachment(a))
    .map((a) => (uploadedFor.has(a) ? uploadedFor.get(a)! : a))
    .filter(Boolean)
    .concat(extra);
  const merged = [...resolved, ...reference];
  return { merged, attachmentIds: resolved.map((x) => x.id), reference };
}
