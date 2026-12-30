// The generate-clip dialog (ENG-6075): the prompt and its reference tags,
// the frame or range of the video previewed, its own per-clip defaults, an
// honest "Generating…" with the time spent, then the clip; and inserting a
// clip into the video previewed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../../../api', () => ({
  BASE: 'http://127.0.0.1:26866/api/v1', authFetch: vi.fn(), fetchArtifacts: vi.fn(async () => []), artifactServeUrl: vi.fn(() => ''),
}));
vi.mock('../../../lib/videoGenerationApi', async (importOriginal) => ({
  ...(await importOriginal()),
  createClip: vi.fn(),
  listClips: vi.fn(),
  readClip: vi.fn(),
  saveClipArtifact: vi.fn(),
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
import { createClip, listClips, readClip, saveClipArtifact, uploadClipReference } from '../../../lib/videoGenerationApi';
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
  it('starts each clip at 10 s and 16:9, or the video previewed\'s ratio, and hints at the reference tags', () => {
    const { unmount } = render(<ClipDialog open />);
    expect(screen.getByRole('spinbutton', { name: 'Duration (seconds)' })).toHaveValue(10);
    expect(screen.getByRole('combobox', { name: 'Ratio' })).toHaveTextContent('16:9');
    unmount();
    render(<ClipDialog open source={{ ...SOURCE, sidecar: { aspect: '9:16' } }} />);
    expect(screen.getByRole('combobox', { name: 'Ratio' })).toHaveTextContent('9:16');
    expect(screen.getByText(/@Image1 or @Video1/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New clip' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('takes the ratio of the video previewed each time it opens, though it stays mounted while closed', () => {
    const { rerender } = render(<ClipDialog open={false} source={null} />);
    rerender(<ClipDialog open source={{ ...SOURCE, sidecar: { aspect: '9:16' } }} />);
    expect(screen.getByRole('combobox', { name: 'Ratio' })).toHaveTextContent('9:16');
    expect(screen.getByRole('spinbutton', { name: 'Duration (seconds)' })).toHaveValue(10);
    rerender(<ClipDialog open={false} source={null} />);
    rerender(<ClipDialog open source={{ ...SOURCE, sidecar: { aspect: '1:1' } }} />);
    expect(screen.getByRole('combobox', { name: 'Ratio' })).toHaveTextContent('1:1');
  });

  it('adds the frame on screen as @Image1 and an upload as @Video1', async () => {
    uploadClipReference.mockResolvedValue({ id: 'f1', filename: 'b-roll.mp4' });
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

  it('sends frames and ranges as the server names them', async () => {
    createClip.mockResolvedValue({ id: 'vid_1', status: 'queued' });
    readClip.mockResolvedValue({ id: 'vid_1', status: 'queued' });
    render(<ClipDialog open source={{ ...SOURCE, selection: { start: 2, end: 6 } }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Frame at 0:12' }));
    fireEvent.click(screen.getByRole('button', { name: 'Range 0:02–0:06' }));
    fireEvent.change(promptBox(), { target: { value: 'Like @Image1, paced like @Video1' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Generate' })); });
    expect(createClip.mock.calls[0][0].references).toEqual([
      { role: 'image', source: { type: 'frame', projectRef: 'p1', artifactId: ID, path: 'promo.mp4', at: 12 } },
      { role: 'video', source: { type: 'range', projectRef: 'p1', artifactId: ID, path: 'promo.mp4', start: 2, end: 6 } },
    ]);
  });

  it('offers the whole video instead of frames and ranges on a cloud server', () => {
    render(<ClipDialog open orgMode source={{ ...SOURCE, selection: { start: 2, end: 6 } }} />);
    expect(screen.queryByRole('button', { name: 'Frame at 0:12' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Range/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'The whole video' }));
    expect(screen.getByRole('list', { name: 'References' })).toHaveTextContent('@Video1');
  });

  it('hides Continue and Edit in the cloud for a video not at 24 fps at the clip size', () => {
    const { rerender } = render(<ClipDialog open orgMode source={{ ...SOURCE, sidecar: { fps: 30, size: { width: 1920, height: 1080 } } }} />);
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.getByText(/need this video at 24 fps/)).toBeInTheDocument();
    rerender(<ClipDialog open orgMode source={{ ...SOURCE, sidecar: { fps: 24, size: { width: 1280, height: 720 }, duration: 12 } }} />);
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    // The desktop conforms it itself.
    rerender(<ClipDialog open source={{ ...SOURCE, sidecar: null }} />);
    expect(screen.getByRole('button', { name: 'Continue' })).toBeInTheDocument();
  });

  it('shows the references limit and refuses an upload over it before sending', async () => {
    const { container } = render(<ClipDialog open />);
    expect(screen.getByText('Up to 45 MB of references in all.')).toBeInTheDocument();
    const big = new File(['x'], 'long-take.mp4', { type: 'video/mp4' });
    Object.defineProperty(big, 'size', { value: 46 * 1024 * 1024 });
    await act(async () => {
      fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [big] } });
    });
    expect(uploadClipReference).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('over 45 MB in all');
  });

  it('continues the video previewed as previousVideo (its range on the desktop), not as a reference', async () => {
    createClip.mockResolvedValue({ id: 'vid_1', status: 'queued' });
    readClip.mockResolvedValue({ id: 'vid_1', status: 'queued' });
    render(<ClipDialog open source={{ ...SOURCE, selection: { start: 2, end: 8 } }} />);
    fireEvent.change(promptBox(), { target: { value: 'Keep going' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Generate' })); });
    expect(createClip.mock.calls[0][0]).toMatchObject({
      previousVideo: { type: 'range', projectRef: 'p1', artifactId: ID, path: 'promo.mp4', start: 2, end: 8 },
      references: [],
    });
  });

  it('continues an uploaded video as previousVideo where nothing is previewed', async () => {
    createClip.mockResolvedValue({ id: 'vid_1', status: 'queued' });
    readClip.mockResolvedValue({ id: 'vid_1', status: 'queued' });
    uploadClipReference.mockResolvedValue({ id: 'f1', filename: 'take.mp4' });
    const { container } = render(<ClipDialog open />);
    await act(async () => {
      fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [new File(['x'], 'take.mp4')] } });
    });
    fireEvent.change(promptBox(), { target: { value: 'Keep going' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Generate' })); });
    expect(createClip.mock.calls[0][0]).toMatchObject({ previousVideo: { type: 'file', fileId: 'f1' }, references: [] });
  });

  it('asks for a prompt first', () => {
    render(<ClipDialog open />);
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Describe the clip first.');
    expect(createClip).not.toHaveBeenCalled();
  });

  it('generates: says how long it has been, plays the clip, keeps it, and continues from it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    createClip.mockResolvedValue({ id: 'vid_1', status: 'queued' });
    readClip.mockResolvedValueOnce({ id: 'vid_1', status: 'in_progress' })
      .mockResolvedValueOnce({ id: 'vid_1', status: 'completed' });
    saveClipArtifact.mockResolvedValue({ artifactId: CLIP, slug: 'city', path: 'clip.mp4', projectId: 'p1' });
    render(<ClipDialog open source={SOURCE} projectId="p1" />);
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Duration (seconds)' }), { target: { value: '6' } });
    fireEvent.change(promptBox(), { target: { value: 'A slow pan' } });
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Generate' })); });
    expect(createClip).toHaveBeenCalledWith({
      prompt: 'A slow pan', duration: 6, ratio: '16:9', resolution: '720p', moderation: 'auto',
      references: [{ role: 'video', source: { type: 'artifact', projectRef: 'p1', artifactId: ID, path: 'promo.mp4' } }],
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.getByRole('status')).toHaveTextContent('Generating… 0:05');
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.getByRole('status')).toHaveTextContent('The clip is ready.');
    expect(document.querySelector('video.clip-dialog-player').getAttribute('src')).toContain('/videos/vid_1/content');

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Keep in project' })); });
    expect(saveClipArtifact).toHaveBeenCalledWith('vid_1', expect.objectContaining({ projectId: 'p1', title: 'A slow pan', duration: 6 }));
    expect(screen.getByRole('status')).toHaveTextContent('kept in the project');

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Generate another' })); });
    expect(createClip.mock.calls[1][0]).toMatchObject({ previousVideo: 'vid_1', references: [] });
  });

  it('says why a clip failed', async () => {
    createClip.mockRejectedValue(Object.assign(new Error('x'), { status: 400, detail: { code: 'content_policy_violation' } }));
    render(<ClipDialog open />);
    fireEvent.change(promptBox(), { target: { value: 'Something' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Generate' })); });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('content policy'));
  });

  it('after a gateway error, says it may still be generating and watches the clip it finds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    createClip.mockRejectedValue(Object.assign(new Error('x'), { status: 504, detail: { code: 'inference_unavailable', mayHaveStarted: true } }));
    listClips.mockResolvedValueOnce({ data: [] })
      .mockResolvedValueOnce({ data: [{ id: 'vid_9', status: 'in_progress', created_at: Math.floor(Date.now() / 1000) }] });
    readClip.mockResolvedValue({ id: 'vid_9', status: 'completed' });
    render(<ClipDialog open />);
    fireEvent.change(promptBox(), { target: { value: 'A wave' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Generate' })); });
    expect(screen.getByRole('status')).toHaveTextContent('may still be generating');
    expect(listClips).toHaveBeenCalledWith(expect.objectContaining({ limit: 5, order: 'desc' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(screen.getByRole('status')).toHaveTextContent('The clip is ready.');
    expect(createClip).toHaveBeenCalledTimes(1);
    // Without a project the clip is watched, not kept.
    expect(screen.getByText('Open a project to keep clips. You can watch this one here.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Keep in project' })).toBeNull();
  });

  it('offers to send again only once no clip shows up', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    createClip.mockRejectedValue(Object.assign(new TypeError('Failed to fetch')));
    listClips.mockResolvedValue({ data: [{ id: 'vid_old', status: 'completed', created_at: 1 }] });
    render(<ClipDialog open />);
    fireEvent.change(promptBox(), { target: { value: 'A wave' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Generate' })); });
    expect(screen.getByRole('button', { name: 'Generate' })).toBeDisabled();
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(listClips).toHaveBeenCalledTimes(3);
    expect(screen.getByRole('alert')).toHaveTextContent("didn't show up in your recent clips");
    expect(screen.getByRole('button', { name: 'Generate' })).toBeEnabled();
    expect(readClip).not.toHaveBeenCalled();
  });

  it('inserts a generated clip: kept first, then handed over as its artifact', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    createClip.mockResolvedValue({ id: 'vid_1', status: 'queued' });
    readClip.mockResolvedValue({ id: 'vid_1', status: 'completed' });
    saveClipArtifact.mockResolvedValue({
      artifactId: CLIP, slug: 'logo', path: 'clip.mp4', projectId: 'p1', agentPath: '.anton/artifacts/logo/clip.mp4',
    });
    const onInsert = vi.fn();
    render(<ClipDialog open source={SOURCE} projectId="p1" insert={{ label: 'At 0:12', onInsert }} />);
    fireEvent.change(promptBox(), { target: { value: 'A logo sting' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Generate' })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Insert' })); });
    expect(onInsert).toHaveBeenCalledWith({
      id: CLIP, projectId: 'p1', slug: 'logo', title: 'A logo sting', path: 'clip.mp4', agentPath: '.anton/artifacts/logo/clip.mp4',
    });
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
  it('names the reasons the server and inference give', () => {
    expect(clipErrorMessage({ detail: { code: 'service_overloaded' } })).toMatch(/busy/);
    expect(clipErrorMessage({ status: 429 })).toMatch(/Too many/);
    expect(clipErrorMessage({ status: 403, detail: { code: 'zdr_restricted', message: 'x' } })).toMatch(/zero data retention/);
    expect(clipErrorMessage({ status: 403, detail: { code: 'video_disabled' } })).toMatch(/turned off/);
    expect(clipErrorMessage({ status: 501, message: 'cut on desktop' })).toMatch(/desktop app/);
    expect(clipErrorMessage({ status: 422, detail: { code: 'project_required', message: 'Keeping a clip needs projectId' } }))
      .toMatch(/Open a project to keep clips/);
    expect(clipErrorMessage({ status: 422, detail: { code: 'references_too_large' } })).toMatch(/more than 45 MB/);
    expect(clipErrorMessage({ status: 422, detail: { code: 'reference_needs_conform' } })).toMatch(/24 fps/);
    expect(clipErrorMessage({ status: 422, detail: { code: 'reference_too_long' } })).toMatch(/longer than 30 seconds/);
    expect(clipErrorMessage({ status: 422, detail: { code: 'reference_too_short' } })).toMatch(/shorter than 4 seconds/);
    expect(clipErrorMessage({ status: 'failed', error: { message: 'Bad prompt' } })).toBe('Bad prompt');
    expect(clipErrorMessage({})).toBe('The clip could not be generated.');
  });
});
