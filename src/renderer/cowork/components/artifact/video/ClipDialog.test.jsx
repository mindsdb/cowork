// The generate-clip dialog (ENG-6075): the prompt and its reference tags,
// the frame or range of the video previewed, the profile's defaults, an
// honest "Generating…" with the time spent, then the clip; and inserting a
// clip into the video previewed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../../../api', () => ({ fetchArtifacts: vi.fn(async () => []), artifactServeUrl: vi.fn(() => '') }));
vi.mock('../../../lib/videoGenerationApi', async (importOriginal) => ({
  ...(await importOriginal()),
  createClip: vi.fn(),
  readClip: vi.fn(),
  uploadClipReference: vi.fn(),
}));
vi.mock('../../../../platform/host', () => ({
  host: { isElectron: true, isWeb: false, isLocalApiOrigin: () => true, getApiOrigin: () => 'http://127.0.0.1:26866' },
}));
vi.mock('../../ui/Modal', () => ({
  Modal: ({ children, open }) => (open ? <div role="dialog">{children}</div> : null),
  ModalHeader: ({ title, subtitle }) => <div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>,
  ModalBody: ({ children }) => <div>{children}</div>,
  ModalFooter: ({ children }) => <div>{children}</div>,
}));

import { fetchArtifacts } from '../../../api';
import { createClip, readClip, uploadClipReference } from '../../../lib/videoGenerationApi';
import { ClipDialog } from './ClipDialog';
import { clipErrorMessage } from './useClipGeneration';

const ID = 'aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa';
const CLIP = 'cccccccccccc4ccc8ccccccccccccccc';
const SOURCE = {
  artifact: { id: ID, projectId: 'p1', title: 'Promo', path: '/a/promo.mp4', draftUrl: `/api/v1/artifacts/drafts/p1/${ID}/promo.mp4` },
  time: 12, selection: null,
};
const RESULT = { id: CLIP, projectId: 'p1', title: 'City', path: '/a/city.mp4', draftUrl: `/api/v1/artifacts/drafts/p1/${CLIP}/city.mp4` };

beforeEach(() => { vi.clearAllMocks(); fetchArtifacts.mockResolvedValue([]); });
afterEach(() => vi.useRealTimers());

const promptBox = () => screen.getByRole('textbox', { name: 'Prompt' });

describe('ClipDialog', () => {
  it('starts from the profile and hints at the reference tags', () => {
    render(<ClipDialog open profile={{ duration: 8, ratio: '9:16', moderation: 'low' }} />);
    expect(screen.getByRole('spinbutton', { name: 'Duration (seconds)' })).toHaveValue(8);
    expect(screen.getByText(/@Image1 or @Video1/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New clip' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('adds the frame on screen as @Image1 and an upload as @Video1', async () => {
    uploadClipReference.mockResolvedValue({ id: 'u1', kind: 'video', name: 'b-roll.mp4' });
    const { container } = render(<ClipDialog open source={SOURCE} />);
    fireEvent.click(screen.getByRole('button', { name: 'Frame at 0:12' }));
    const file = new File(['x'], 'b-roll.mp4', { type: 'video/mp4' });
    await act(async () => {
      fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [file] } });
    });
    const refs = screen.getByRole('list', { name: 'References' });
    expect(refs).toHaveTextContent('@Image1');
    expect(refs).toHaveTextContent('@Video1');
    fireEvent.click(screen.getByRole('button', { name: 'Remove @Image1, Frame at 0:12' }));
    expect(screen.getByRole('list', { name: 'References' })).not.toHaveTextContent('Frame at 0:12');
  });

  it('asks for a prompt first', () => {
    render(<ClipDialog open />);
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Describe the clip first.');
    expect(createClip).not.toHaveBeenCalled();
  });

  it('generates: says how long it has been, then shows the clip', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    createClip.mockResolvedValue({ id: 'job-1', status: 'queued' });
    readClip.mockResolvedValueOnce({ id: 'job-1', status: 'in_progress' })
      .mockResolvedValueOnce({ id: 'job-1', status: 'completed', artifact: RESULT });
    render(<ClipDialog open source={SOURCE} profile={{ duration: 6 }} />);
    fireEvent.change(promptBox(), { target: { value: 'A slow pan' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Generate' })); });
    expect(createClip).toHaveBeenCalledWith(expect.objectContaining({
      prompt: 'A slow pan', mode: 'continue', duration: 6, ratio: '16:9', resolution: '720p', moderation: 'auto',
      previousVideo: { artifact: { projectRef: 'p1', artifactId: ID } }, projectRef: 'p1',
    }));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.getByRole('status')).toHaveTextContent('Generating… 0:05');
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.getByRole('status')).toHaveTextContent('The clip is ready.');
    expect(document.querySelector('video.clip-dialog-player')).not.toBeNull();
  });

  it('says why a clip failed', async () => {
    createClip.mockRejectedValue(Object.assign(new Error('x'), { code: 'content_policy_violation' }));
    render(<ClipDialog open />);
    fireEvent.change(promptBox(), { target: { value: 'Something' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Generate' })); });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('content policy'));
  });

  it('inserts a generated clip', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    createClip.mockResolvedValue({ id: 'job-1', status: 'queued' });
    readClip.mockResolvedValue({ id: 'job-1', status: 'completed', artifact: RESULT });
    const onInsert = vi.fn();
    render(<ClipDialog open source={SOURCE} insert={{ label: 'At 0:12', onInsert }} />);
    fireEvent.change(promptBox(), { target: { value: 'A logo sting' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Generate' })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
    expect(onInsert).toHaveBeenCalledWith(RESULT);
  });

  it('explains when no video model can run, and offers only the project\'s clips to insert', async () => {
    fetchArtifacts.mockResolvedValue([RESULT, SOURCE.artifact]);
    const onInsert = vi.fn();
    render(<ClipDialog open canGenerate={false} source={SOURCE} insert={{ label: 'At 0:12', onInsert }} />);
    const radio = await screen.findByRole('radio', { name: 'City' });
    // The video previewed is not offered as its own clip.
    expect(screen.queryByRole('radio', { name: 'Promo' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Generate a clip' }));
    expect(screen.getByRole('note')).toHaveTextContent('needs a video model');
    fireEvent.click(screen.getByRole('button', { name: 'Clips in this project' }));
    fireEvent.click(radio.isConnected ? radio : screen.getByRole('radio', { name: 'City' }));
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
    expect(onInsert).toHaveBeenCalledWith(RESULT);
  });
});

describe('clipErrorMessage', () => {
  it('names the known failures', () => {
    expect(clipErrorMessage({ code: 'service_overloaded' })).toMatch(/busy/);
    expect(clipErrorMessage({ status: 429 })).toMatch(/Too many/);
    expect(clipErrorMessage({ error: { code: 'zdr_required' } })).toMatch(/zero data retention/);
    expect(clipErrorMessage({})).toBe('The clip could not be generated.');
  });
});
