type Attachment = { id: string; pendingFile?: File; mime?: string; source?: string };

// Numbered references to the images attached to a composer draft (ENG-5498).
//
// People paste several screenshots and then need to say which one they mean
// ("put [image 2] on the title slide"). Each image attachment gets a number:
// its 1-based position among the draft's IMAGE attachments, in attach order.
// Other files get no number and do not count. Attaching an image writes
// `[image N]` into the text at the caret; removing one renumbers the later
// images and rewrites the text's references to match.
//
// The contract with cowork-server: the server labels the turn's images by
// their order in `attachment_ids`, counting image/* files only. So these
// numbers hold only while the send keeps the draft's order (see
// resolveComposerAttachments) and counts exactly what the server counts: a
// file sent in `attachment_ids` whose type is image/*. Drive and Notion picks
// are never sent as attachment ids, so they never take a number.
//
// The reference text stays English, `[image N]`, in every locale: it is what
// the model and the server read. Only the chip's label is translated.

const REFERENCE_ONLY_SOURCES = new Set(['gdrive', 'notion']);

/** The type the server will record for this attachment: a pending file
    uploads with its File's type (the multipart part's content type), and an
    uploaded one carries the server's own `mime`. */
function attachmentType(attachment: Attachment) {
  const file = attachment?.pendingFile;
  if (file && typeof file.type === 'string' && file.type) return file.type;
  return typeof attachment?.mime === 'string' ? attachment.mime : '';
}

/** Whether this attachment takes an image number. */
export function isImageRefAttachment(attachment: Attachment | null) {
  if (!attachment || typeof attachment !== 'object') return false;
  if (REFERENCE_ONLY_SOURCES.has(attachment.source ?? '')) return false;
  return attachmentType(attachment).toLowerCase().startsWith('image/');
}

/** Map of attachment id → image number (1-based), images only, in list order. */
export function imageRefNumbers(attachments: Attachment[]) {
  const numbers = new Map<string, number>();
  let n = 0;
  for (const attachment of Array.isArray(attachments) ? attachments : []) {
    if (isImageRefAttachment(attachment)) numbers.set(attachment.id, ++n);
  }
  return numbers;
}

/** The numbers `added` take once appended to `existing`, in order. */
export function imageRefNumbersForAdded(existing: Attachment[], added: Attachment[]) {
  const list = Array.isArray(added) ? added : [];
  const numbers = imageRefNumbers([...(Array.isArray(existing) ? existing : []), ...list]);
  return list.map((a) => numbers.get(a?.id)).filter((n) => n != null);
}

/** The text reference for image `n`. Always English: the model reads it. */
export function imageRefText(n: number) {
  return `[image ${n}]`;
}

/**
 * Insert references to the images numbered `numbers` at `caret`:
 * `[image 1] [image 2] `, with a trailing space, and a leading space when the
 * caret follows a non-space character. Returns the new text and the caret
 * right after the inserted text.
 */
export function insertImageRefs(text: string, caret: number, numbers: number[]) {
  const value = typeof text === 'string' ? text : '';
  if (!Array.isArray(numbers) || !numbers.length) return { text: value, caret };
  const at = Math.max(0, Math.min(Number.isFinite(caret) ? caret : value.length, value.length));
  const before = value.slice(0, at);
  const after = value.slice(at);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  // A space already right after the caret serves as the trailing one.
  const refs = numbers.map(imageRefText).join(' ');
  const trail = after.startsWith(' ') ? '' : ' ';
  const inserted = `${lead}${refs}${trail}`;
  return { text: before + inserted + after, caret: at + inserted.length + (trail ? 0 : 1) };
}

const REF_PATTERN = /\[(image) (\d+)\]/gi;

/**
 * Image `removed` left the draft: drop its references (each with one adjacent
 * space, so no double space is left) and renumber the later images'
 * references down by one. One pass over the original text, so `[image 2]` →
 * `[image 1]` and `[image 3]` → `[image 2]` never collide. `caret` is mapped
 * to the same place in the new text.
 */
export function removeImageRef(text: string, removed: number, caret: number) {
  const value = typeof text === 'string' ? text : '';
  const at = Number.isFinite(caret) ? Math.max(0, Math.min(caret, value.length)) : value.length;
  // Edits over the original text, in order: [start, end, replacement].
  const edits: [number, number, string][] = [];
  let consumedUntil = 0;
  for (const match of value.matchAll(REF_PATTERN)) {
    const n = Number(match[2]);
    let start = match.index;
    let end = start + match[0].length;
    if (n === removed) {
      if (value[end] === ' ') end += 1;
      else if (start > consumedUntil && value[start - 1] === ' ') start -= 1;
      edits.push([start, end, '']);
    } else if (n > removed) {
      edits.push([start, end, `[${match[1]} ${n - 1}]`]);
    }
    consumedUntil = end;
  }
  if (!edits.length) return { text: value, caret: at };
  let out = '';
  let last = 0;
  let mapped = null;
  let shift = 0;
  for (const [start, end, replacement] of edits) {
    if (mapped === null && at < end) {
      mapped = at <= start ? at + shift : start + shift + replacement.length;
    }
    out += value.slice(last, start) + replacement;
    shift += replacement.length - (end - start);
    last = end;
  }
  out += value.slice(last);
  return { text: out, caret: mapped === null ? at + shift : mapped };
}
