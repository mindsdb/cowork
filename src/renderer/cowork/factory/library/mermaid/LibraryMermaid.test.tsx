import { createHash } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MarkdownContent } from '../../../components/markdown/MarkdownContent';
import { PREVIEW_FRAME_NAME, PREVIEW_SANDBOX, previewFramePolicy } from '../../../preview/frameDocument';
import { PREVIEW_PARENT_LIMITS } from '../../../preview/limits';
import { PREVIEW_TOKEN_META_NAME } from '../../../preview/runtime/protocol';
import { LibraryReader } from '../LibraryReader';
import { loadMermaidBundle } from './bundle';
import { prepareMermaidImage } from './image';

vi.mock('./bundle', () => ({ loadMermaidBundle: vi.fn() }));
vi.mock('../../../lib/skillsStore', () => ({ useSkillNames: () => new Set() }));

const scriptText = 'void 0;';
const scriptSha256 = createHash('sha256').update(scriptText).digest('base64');
const diagram = 'sequenceDiagram\n    Reader->>Writer: Review';
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 20" data-diagram="sequence"><text>Review</text></svg>';
const result = { type: 'mermaid-result', svg, alt: '' };
const createUrl = vi.fn<(blob: Blob) => string>(() => 'blob:mermaid-figure');
const revokeUrl = vi.fn();
const fence = (source: string, lang = 'mermaid') => ['```' + lang, source, '```'].join('\n');
const reader = (text: string, pageId = 'plan') => <LibraryReader pageId={pageId} text={text} loadPage={vi.fn()} />;

beforeEach(() => {
  vi.mocked(loadMermaidBundle).mockReset().mockResolvedValue({ scriptText, scriptSha256 });
  createUrl.mockClear();
  revokeUrl.mockClear();
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = createUrl;
    static revokeObjectURL = revokeUrl;
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function frameHandle(iframe: HTMLIFrameElement) {
  const frameWindow = iframe.contentWindow!;
  const token = new DOMParser().parseFromString(iframe.srcdoc, 'text/html')
    .querySelector(`meta[name="${PREVIEW_TOKEN_META_NAME}"]`)!.getAttribute('content')!;
  const sent = vi.spyOn(frameWindow, 'postMessage').mockImplementation(() => {});
  function post(data: object, sender: Window | null = frameWindow) {
    act(() => { window.dispatchEvent(new MessageEvent('message', { data, source: sender })); });
  }
  return { iframe, token, sent, post, frameWindow };
}

async function mountedFrame() {
  return frameHandle(await screen.findByTitle<HTMLIFrameElement>('Diagram'));
}

it('gives responsive SVG an intrinsic size and extracts its accessible text inside the frame', () => {
  const markup = '<svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="-8 -5.5 650.5 210">'
    + '<title>Plan review</title><desc>The reader asks the writer for a review.</desc><g><title>Node</title></g></svg>';
  const prepared = prepareMermaidImage(markup);
  const image = new DOMParser().parseFromString(prepared.svg, 'image/svg+xml').documentElement;
  expect(image.getAttribute('width')).toBe('650.5');
  expect(image.getAttribute('height')).toBe('210');
  expect(image.getAttribute('viewBox')).toBe('-8 -5.5 650.5 210');
  expect(prepared.alt).toBe('Plan review The reader asks the writer for a review.');

  const fixed = svg.replace('viewBox', 'width="150" height="100" viewBox');
  expect(prepareMermaidImage(fixed)).toEqual({ svg: fixed, alt: '' });
});

it('sends the source to its isolated frame and shows its reply only as a blob image at the fenced line', async () => {
  const view = render(reader('# Plan\n\n' + fence(diagram) + '\n\n' + fence('{"type":"bar"}', 'chartjs')));
  const { iframe, token, post, sent } = await mountedFrame();
  const anchor = view.container.querySelector('[data-line="3"]');
  expect(anchor).toHaveAttribute('data-mermaid-source', diagram);
  expect(iframe.name).toBe(PREVIEW_FRAME_NAME);
  expect(iframe.getAttribute('sandbox')).toBe(PREVIEW_SANDBOX);
  expect(iframe.srcdoc).toContain(previewFramePolicy(scriptSha256));
  expect(iframe.srcdoc).not.toContain(diagram);
  expect(view.container.querySelector('[data-line="8"] pre')).toHaveTextContent('{"type":"bar"}');

  post({ type: 'mermaid-ready', token });
  post({ type: 'mermaid-ready', token });
  expect(sent).toHaveBeenCalledExactlyOnceWith({ type: 'mermaid-render', token, source: diagram }, '*');
  post({ ...result, token, alt: 'Reader asks Writer for a review' });
  const image = screen.getByRole('img', { name: 'Reader asks Writer for a review' });
  expect(image).toHaveAttribute('src', 'blob:mermaid-figure');
  expect(image).toHaveAttribute('data-line', '3');
  expect(anchor).toContainElement(image);
  expect(createUrl.mock.calls[0][0].type).toBe('image/svg+xml');
  expect(await createUrl.mock.calls[0][0].text()).toBe(svg);
  expect(view.container.querySelector('svg[data-diagram]')).toBeNull();
  expect(iframe).not.toBeInTheDocument();
  const disclose = screen.getByRole('button', { name: 'Show source' });
  expect(disclose).toHaveAttribute('aria-expanded', 'false');
  expect(anchor?.querySelector('pre')).toBeNull();
  fireEvent.click(disclose);
  expect(screen.getByRole('button', { name: 'Hide source' })).toHaveAttribute('aria-expanded', 'true');
  expect(anchor?.querySelector('pre code')?.textContent).toBe(diagram);
  fireEvent.click(disclose);
  expect(anchor?.querySelector('pre')).toBeNull();
  view.unmount();
  expect(revokeUrl).toHaveBeenCalledExactlyOnceWith('blob:mermaid-figure');
});

it('checks the frame window and token at each step and accepts one result only after sending the source', async () => {
  render(reader(fence(diagram)));
  const { token, sent, post } = await mountedFrame();
  post({ type: 'mermaid-ready', token }, window);
  post({ type: 'mermaid-ready' });
  post({ ...result, token });
  expect(sent).not.toHaveBeenCalled();
  expect(createUrl).not.toHaveBeenCalled();
  post({ type: 'mermaid-ready', token });
  post({ ...result, token }, window);
  post(result);
  post({ ...result, token, alt: 42 });
  expect(createUrl).not.toHaveBeenCalled();
  post({ ...result, token });
  post({ ...result, token });
  expect(createUrl).toHaveBeenCalledTimes(1);
});

it('shows code when parsing or image decoding fails', async () => {
  const bad = 'flowchart TD\nA -->';
  const view = render(reader(fence(bad)));
  const frame = await mountedFrame();
  frame.post({ type: 'mermaid-ready', token: frame.token });
  frame.post({ type: 'mermaid-error', token: frame.token });
  expect(view.container.querySelector('[data-line="1"] pre code')?.textContent).toBe(bad);
  expect(view.container.querySelector('iframe, img')).toBeNull();

  view.rerender(reader(fence(diagram)));
  const next = await mountedFrame();
  next.post({ type: 'mermaid-ready', token: next.token });
  next.post({ ...result, token: next.token });
  fireEvent.error(screen.getByRole('img', { name: 'Diagram' }));
  expect(view.container.querySelector('[data-line="1"] pre code')?.textContent).toBe(diagram);
  expect(view.container.querySelector('img')).toBeNull();
  expect(revokeUrl).toHaveBeenCalledExactlyOnceWith('blob:mermaid-figure');
});

it('loads the bundle only for permitted reader fences, including both sides of the node limit', async () => {
  const nodes = (count: number) => ['flowchart TD', ...Array.from({ length: count }, (_, i) => `n${i}[Node ${i}]`)].join('\n');
  const view = render(reader(fence('{"type":"bar"}', 'chartjs')));
  view.rerender(reader(fence(nodes(101)) + '\n\n' + fence('é'.repeat(10_001))));
  expect(view.container.querySelectorAll('pre')).toHaveLength(2);
  view.rerender(<MarkdownContent text={fence(diagram)} enableCharts={false} />);
  expect(view.container.querySelector('pre')).toHaveTextContent('Reader->>Writer');
  expect(loadMermaidBundle).not.toHaveBeenCalled();
  view.rerender(reader(fence(nodes(100))));
  expect((await mountedFrame()).iframe).toBeInTheDocument();
  expect(loadMermaidBundle).toHaveBeenCalledTimes(1);
});

it('keeps simultaneous diagrams separate and ignores late replies when the page or its version changes', async () => {
  const view = render(reader(fence(diagram) + '\n\n' + fence('flowchart TD\nA --> B')));
  const [first, second] = (await screen.findAllByTitle<HTMLIFrameElement>('Diagram')).map(frameHandle);
  expect(first.token).not.toBe(second.token);
  first.post({ type: 'mermaid-ready', token: first.token });
  second.post({ type: 'mermaid-ready', token: second.token });
  second.post({ ...result, token: second.token }, first.frameWindow);
  expect(createUrl).not.toHaveBeenCalled();
  view.rerender(reader(fence('flowchart TD\nB --> C')));
  const next = await mountedFrame();
  first.post({ ...result, token: first.token });
  second.post({ ...result, token: second.token });
  next.post({ type: 'mermaid-ready', token: next.token });
  view.rerender(reader('A different page.', 'other'));
  next.post({ ...result, token: next.token });
  expect(createUrl).not.toHaveBeenCalled();
  expect(loadMermaidBundle).toHaveBeenCalledTimes(3);
});

it('keeps the source when the bundle is unavailable or the frame never responds', async () => {
  vi.mocked(loadMermaidBundle).mockRejectedValueOnce(new Error('Bundle unavailable'));
  const view = render(reader(fence(diagram)));
  await waitFor(() => expect(view.container.querySelector('pre code')?.textContent).toBe(diagram));
  expect(view.container.querySelector('iframe')).toBeNull();
  vi.useFakeTimers();
  await act(async () => { view.rerender(reader(fence('flowchart TD\nA --> B'))); });
  expect(view.container.querySelector('iframe')).not.toBeNull();
  act(() => { vi.advanceTimersByTime(PREVIEW_PARENT_LIMITS.readyTimeoutMs); });
  expect(view.container.querySelector('iframe, img')).toBeNull();
  expect(view.container.querySelector('pre')).toHaveTextContent('A --> B');
});

it('starts the frame-ready watchdog after a slow bundle download completes', async () => {
  vi.useFakeTimers();
  let finishDownload!: () => void;
  vi.mocked(loadMermaidBundle).mockImplementationOnce(() => new Promise(resolve => {
    finishDownload = () => resolve({ scriptText, scriptSha256 });
  }));
  const view = render(reader(fence(diagram)));
  act(() => { vi.advanceTimersByTime(PREVIEW_PARENT_LIMITS.readyTimeoutMs + 1000); });
  expect(view.container.querySelector('iframe')).toBeNull();
  await act(async () => { finishDownload(); });
  const frame = frameHandle(screen.getByTitle<HTMLIFrameElement>('Diagram'));
  frame.post({ type: 'mermaid-ready', token: frame.token });
  frame.post({ ...result, token: frame.token });
  expect(screen.getByRole('img', { name: 'Diagram' })).toHaveAttribute('src', 'blob:mermaid-figure');
});

it('offers zoom on a drawn diagram in a Library page, named for the diagram, and opens its image on white', async () => {
  render(<LibraryReader pageId="plan" path="plan/2026-12-03-plan-pg_x.md" text={fence(diagram)} loadPage={vi.fn()} />);
  const { token, post } = await mountedFrame();
  post({ type: 'mermaid-ready', token });
  post({ ...result, token, alt: 'Reader asks Writer for a review' });
  const zoom = screen.getByRole('button', { name: 'Zoom diagram: Reader asks Writer for a review' });
  expect(zoom).toHaveTextContent('Zoom diagram');
  fireEvent.click(zoom);
  const dialog = await screen.findByRole('dialog', { name: 'Reader asks Writer for a review' });
  const zoomed = dialog.querySelector('img')!;
  expect(zoomed).toHaveAttribute('src', 'blob:mermaid-figure');
  expect(zoomed.style.background).toBe('white');
  expect(createUrl).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(zoom).toHaveFocus());

  fireEvent.click(screen.getByRole('img', { name: 'Reader asks Writer for a review' }));
  expect(await screen.findByRole('dialog', { name: 'Reader asks Writer for a review' })).toBeInTheDocument();
});

it('names the Zoom button of a diagram with no accessible text for what it is', async () => {
  render(reader(fence(diagram)));
  const { token, post } = await mountedFrame();
  post({ type: 'mermaid-ready', token });
  post({ ...result, token });
  expect(screen.getByRole('button', { name: 'Zoom diagram' })).toBeInTheDocument();
});

it('keeps the view open while a version that adds a code block above draws the diagram again, then shows the new drawing', async () => {
  const view = render(reader('Intro.\n\n' + fence(diagram)));
  const first = await mountedFrame();
  first.post({ type: 'mermaid-ready', token: first.token });
  first.post({ ...result, token: first.token });
  const zoom = screen.getByRole('button', { name: 'Zoom diagram' });
  fireEvent.click(zoom);
  const dialog = await screen.findByRole('dialog', { name: 'Diagram' });

  // The diagram's block moves to a new key, so it mounts again and draws in a new frame.
  createUrl.mockReturnValueOnce('blob:mermaid-again');
  view.rerender(reader('Intro.\n\n' + fence('npm test', 'sh') + '\n\n' + fence(diagram)));
  const second = await mountedFrame();
  expect(zoom.isConnected).toBe(false);
  expect(screen.getByRole('dialog', { name: 'Diagram' })).toBe(dialog);
  expect(dialog.querySelector('img')).toHaveAttribute('src', 'blob:mermaid-figure');
  second.post({ type: 'mermaid-ready', token: second.token });
  second.post({ ...result, token: second.token });
  expect(dialog.querySelector('img')).toHaveAttribute('src', 'blob:mermaid-again');

  fireEvent.keyDown(document.activeElement ?? dialog, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(screen.getByRole('button', { name: 'Zoom diagram' })).toHaveFocus());
});

it('offers diagram zoom in a Library reader without page images, and none in a reader view outside the Library, such as a skill\'s', async () => {
  const view = render(reader(fence(diagram)));
  const inReader = await mountedFrame();
  inReader.post({ type: 'mermaid-ready', token: inReader.token });
  inReader.post({ ...result, token: inReader.token });
  expect(screen.getByRole('button', { name: 'Zoom diagram' })).toBeInTheDocument();
  view.unmount();

  render(<MarkdownContent text={fence(diagram)} reader />);
  const { token, post } = await mountedFrame();
  post({ type: 'mermaid-ready', token });
  post({ ...result, token, alt: 'Reader asks Writer for a review' });
  const image = screen.getByRole('img', { name: 'Reader asks Writer for a review' });
  expect(screen.queryByRole('button', { name: /Zoom diagram/ })).toBeNull();
  fireEvent.click(image);
  expect(screen.queryByRole('dialog')).toBeNull();
});
