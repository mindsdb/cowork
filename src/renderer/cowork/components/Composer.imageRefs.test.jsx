// ENG-5498: an image pasted, dropped or picked into the composer writes
// `[image N]` at the caret and its chip reads "image N", so the person can say
// which screenshot they mean. Removing an image renumbers text and chips.
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { useState } from 'react';
import Composer from './Composer';
import { ToastProvider } from './ui/Toast';
import { localFileAttachments } from '../lib/localFileAttachments';
import { __resetDraftsForTests } from '../lib/draftStore';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, fetchSkills: vi.fn(async () => []) };
});

// What App does: attachments appended in attach order, the added ones returned.
function Harness({ initial = [] }) {
  const [attachments, setAttachments] = useState(initial);
  const onAttachFiles = (files) => {
    const list = localFileAttachments(files);
    setAttachments((prev) => [...prev, ...list]);
    return list;
  };
  const onRemoveAttachment = (id) => setAttachments((prev) => prev.filter((a) => a.id !== id));
  return (
    <Composer
      onSend={vi.fn()}
      project={{ name: 'general' }}
      projects={[{ name: 'general' }]}
      models={[]}
      attachments={attachments}
      onAttachFiles={onAttachFiles}
      onRemoveAttachment={onRemoveAttachment}
    />
  );
}

const textarea = () => document.querySelector('textarea.composer-textarea');
const image = (bytes) => new File([new Uint8Array(bytes)], 'image.png', { type: 'image/png' });
const pdf = () => new File(['%PDF'], 'brief.pdf', { type: 'application/pdf' });
const paste = (files) => fireEvent.paste(textarea(), {
  clipboardData: { items: files.map((f) => ({ kind: 'file', getAsFile: () => f })), files },
});
const chipMetas = () => [...document.querySelectorAll('.attachment-chip-meta')].map((el) => el.textContent);

describe('Composer — numbered image references (ENG-5498)', () => {
  beforeEach(() => {
    localStorage.clear();
    __resetDraftsForTests();
  });
  afterEach(cleanup);

  it('pasting two images inserts [image 1] [image 2] and labels their chips', async () => {
    render(<Harness />, { wrapper: ToastProvider });
    paste([image([1]), image([1, 2])]);

    await waitFor(() => expect(textarea().value).toBe('[image 1] [image 2] '));
    expect(textarea().selectionStart).toBe('[image 1] [image 2] '.length);
    expect(chipMetas()).toEqual(['image 1 · Queued', 'image 2 · Queued']);
  });

  it('adds a leading space after typed text and numbers after existing images', async () => {
    render(<Harness />, { wrapper: ToastProvider });
    paste([image([1])]);
    await waitFor(() => expect(textarea().value).toBe('[image 1] '));
    fireEvent.change(textarea(), { target: { value: '[image 1] compare with' } });
    textarea().setSelectionRange(22, 22);

    paste([image([1, 2])]);
    await waitFor(() => expect(textarea().value).toBe('[image 1] compare with [image 2] '));
  });

  it('gives a non-image file no reference and no number', async () => {
    render(<Harness />, { wrapper: ToastProvider });
    paste([pdf()]);
    await waitFor(() => expect(chipMetas()).toEqual(['Queued']));
    expect(textarea().value).toBe('');

    paste([image([1])]);
    await waitFor(() => expect(textarea().value).toBe('[image 1] '));
    expect(chipMetas()).toEqual(['Queued', 'image 1 · Queued']);
  });

  it('removing the first image renumbers the text and the chips', async () => {
    render(<Harness />, { wrapper: ToastProvider });
    paste([image([1]), image([1, 2]), image([1, 2, 3])]);
    await waitFor(() => expect(textarea().value).toBe('[image 1] [image 2] [image 3] '));
    fireEvent.change(textarea(), { target: { value: 'put [image 1] on [image 3], not [image 2]' } });

    fireEvent.click(screen.getAllByRole('button', { name: 'Remove attachment' })[0]);

    await waitFor(() => expect(textarea().value).toBe('put on [image 2], not [image 1]'));
    expect(chipMetas()).toEqual(['image 1 · Queued', 'image 2 · Queued']);
  });

  it('deleting a reference by hand keeps the image', async () => {
    render(<Harness />, { wrapper: ToastProvider });
    paste([image([1])]);
    await waitFor(() => expect(textarea().value).toBe('[image 1] '));
    fireEvent.change(textarea(), { target: { value: '' } });
    expect(chipMetas()).toEqual(['image 1 · Queued']);
  });

  it('labels a restored draft\'s images by their order, as its text was written', () => {
    const restored = localFileAttachments([image([1]), pdf(), image([1, 2])]);
    render(<Harness initial={restored} />, { wrapper: ToastProvider });
    expect(chipMetas()).toEqual(['image 1 · Queued', 'Queued', 'image 2 · Queued']);
  });
});
