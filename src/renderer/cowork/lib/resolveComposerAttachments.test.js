// ENG-5498: the server numbers a turn's images by their order in
// `attachment_ids`, so the send must keep the composer's attachment order.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api', () => ({ uploadAttachments: vi.fn() }));

import { uploadAttachments } from '../api';
import { resolveComposerAttachmentsForSend } from './resolveComposerAttachments';
import { imageRefNumbers } from './imageRefs';

const pending = (id, type) => {
  const name = `${id}.${type.split('/')[1]}`;
  return { id: `local-${id}`, source: 'file', name, mime: type, pendingFile: new File(['x'], name, { type }) };
};

describe('resolveComposerAttachmentsForSend', () => {
  beforeEach(() => { uploadAttachments.mockReset(); });

  it('sends attachment ids in the composer order, uploaded now or already, after a slow upload', async () => {
    const draft = [
      pending('shot1', 'image/png'),
      { id: 'srv-doc', source: 'file', name: 'brief.pdf', mime: 'application/pdf' },
      pending('shot2', 'image/jpeg'),
      { id: 'drive-1', source: 'gdrive', name: 'Deck', mime: 'image/png' },
      { id: 'srv-img', source: 'file', name: 'old.png', mime: 'image/png' },
      pending('notes', 'text/plain'),
    ];
    // A slow upload: it settles after a later-scheduled timer.
    uploadAttachments.mockImplementation(async (files) => {
      await new Promise((r) => setTimeout(r, 5));
      return files.map((f) => ({ id: `srv-${f.name}`, name: f.name, mime: f.type }));
    });

    const { attachmentIds, merged, reference } = await resolveComposerAttachmentsForSend('general', 'conv-1', draft);

    expect(uploadAttachments.mock.calls[0][0].map((f) => f.name)).toEqual(['shot1.png', 'shot2.jpeg', 'notes.plain']);
    expect(attachmentIds).toEqual(['srv-shot1.png', 'srv-doc', 'srv-shot2.jpeg', 'srv-img', 'srv-notes.plain']);
    expect(reference.map((a) => a.id)).toEqual(['drive-1']);

    // The server's image labels (images among attachment_ids, in order) are
    // the composer's: shot1 = image 1, shot2 = image 2, old.png = image 3.
    const composer = [...imageRefNumbers(draft).values()];
    const sent = [...imageRefNumbers(merged.filter((a) => attachmentIds.includes(a.id))).entries()];
    expect(composer).toEqual([1, 2, 3]);
    expect(sent).toEqual([['srv-shot1.png', 1], ['srv-shot2.jpeg', 2], ['srv-img', 3]]);
  });

  it('sends nothing to upload when the draft has no pending files', async () => {
    const draft = [{ id: 'a', mime: 'image/png' }, { id: 'b', mime: 'image/png' }];
    const { attachmentIds } = await resolveComposerAttachmentsForSend('general', 'conv-1', draft);
    expect(uploadAttachments).not.toHaveBeenCalled();
    expect(attachmentIds).toEqual(['a', 'b']);
  });

  it('refuses pending files without a saved conversation', async () => {
    await expect(resolveComposerAttachmentsForSend('general', 'tmp-1', [pending('a', 'image/png')])).rejects.toThrow();
    await expect(resolveComposerAttachmentsForSend(null, 'conv-1', [pending('a', 'image/png')])).rejects.toThrow();
  });
});
