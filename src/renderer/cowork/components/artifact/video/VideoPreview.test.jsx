// The video preview (ENG-6072): play, seek, scenes, versions, the plain
// player with no sidecar, the shortcuts, comments and "Insert clip".
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { VideoPreview } from './VideoPreview';

const SCENES = [
  { id: 's1', start: 0, end: 10, label: 'Intro' },
  { id: 's2', start: 10, end: 20, label: 'Features' },
  { id: 's3', start: 20, end: 30, label: 'Pricing' },
];

let paused;
beforeEach(() => {
  paused = true;
  vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(() => paused);
  vi.spyOn(HTMLMediaElement.prototype, 'duration', 'get').mockReturnValue(30);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function play() {
    paused = false;
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function pause() {
    paused = true;
    this.dispatchEvent(new Event('pause'));
  });
});
afterEach(() => vi.restoreAllMocks());

function setup(props = {}) {
  const controllerRef = createRef();
  const view = render(<VideoPreview src="blob:promo" title="Promo" controllerRef={controllerRef} {...props} />);
  const video = view.container.querySelector('video');
  act(() => { fireEvent.loadedMetadata(video); });
  return { ...view, video, controllerRef };
}

describe('VideoPreview', () => {
  it('plays and pauses from the button and the picture', () => {
    const { video } = setup();
    fireEvent.click(screen.getAllByRole('button', { name: 'Play' })[1]);
    expect(video.play).toHaveBeenCalled();
    expect(screen.getAllByRole('button', { name: 'Pause' })).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button', { name: 'Pause' })[0]);
    expect(video.pause).toHaveBeenCalled();
  });

  it('seeks with the keyboard shortcuts and reports the time', () => {
    const onTimeChange = vi.fn();
    const { video } = setup({ onTimeChange, fps: 25 });
    const toolbar = screen.getByRole('toolbar');
    fireEvent.keyDown(toolbar, { key: 'ArrowRight' });
    expect(video.currentTime).toBe(5);
    fireEvent.keyDown(toolbar, { key: 'l' });
    expect(video.currentTime).toBe(15);
    fireEvent.keyDown(toolbar, { key: 'j' });
    expect(video.currentTime).toBe(5);
    fireEvent.keyDown(toolbar, { key: '.' });
    expect(video.currentTime).toBeCloseTo(5.04);
    fireEvent.keyDown(toolbar, { key: 'End' });
    expect(video.currentTime).toBe(30);
    fireEvent.keyDown(toolbar, { key: 'Home' });
    expect(video.currentTime).toBe(0);
    expect(onTimeChange).toHaveBeenLastCalledWith(0);
    fireEvent.keyDown(toolbar, { key: ' ' });
    expect(video.play).toHaveBeenCalled();
  });

  it('leaves the shortcuts alone while typing', () => {
    const { video } = setup({ versions: [{ file: 'a.mp4', aspect: '16:9' }, { file: 'b.mp4', aspect: '9:16' }] });
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowRight' });
    expect(video.currentTime).toBe(0);
  });

  it('draws the scenes, and a scene mark seeks to its start', () => {
    const { video, container } = setup({ scenes: SCENES });
    expect(container.querySelectorAll('[data-scene-id]')).toHaveLength(3);
    expect(screen.getByText('Features')).toBeInTheDocument();
    fireEvent.click(container.querySelector('[data-scene-id="s2"]'));
    expect(video.currentTime).toBe(10);
    fireEvent.keyDown(screen.getByRole('toolbar'), { key: 'PageDown' });
    expect(video.currentTime).toBe(20);
    expect(screen.getByRole('slider', { name: 'Timeline' }).getAttribute('aria-valuetext')).toContain('Pricing');
  });

  it('switches versions', () => {
    const onVersionChange = vi.fn();
    const versions = [
      { name: 'Main', file: 'promo.mp4', aspect: '16:9', main: true },
      { name: 'Vertical', file: 'promo-9x16.mp4', aspect: '9:16', main: false },
    ];
    setup({ versions, version: versions[0], onVersionChange });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'promo-9x16.mp4' } });
    expect(onVersionChange).toHaveBeenCalledWith(versions[1]);
  });

  it('is a plain player with no sidecar: no scenes, no switcher, no markers', () => {
    const { container } = setup();
    expect(container.querySelector('.video-timeline-scenes')).toBeNull();
    expect(container.querySelector('.video-timeline-markers')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByRole('slider', { name: 'Timeline' })).toBeInTheDocument();
  });

  it('says so when the file fails', () => {
    render(<VideoPreview src="" failed />);
    expect(screen.getByRole('alert')).toHaveTextContent('could not');
  });

  it('comments at the playhead and over the selection, and marks a range with I and O', () => {
    const onComment = vi.fn();
    const onSelectionChange = vi.fn();
    const { video, rerender, controllerRef } = setup({ canComment: true, onComment, onSelectionChange });
    act(() => { controllerRef.current.seek(12); });
    fireEvent.click(screen.getByRole('button', { name: /Comment at 0:12/ }));
    expect(onComment).toHaveBeenCalledWith({ start: 12 });

    const toolbar = screen.getByRole('toolbar');
    fireEvent.keyDown(toolbar, { key: 'i' });
    video.currentTime = 15;
    fireEvent.keyDown(toolbar, { key: 'o' });
    expect(onSelectionChange).toHaveBeenCalledWith({ start: 12, end: 15 });

    rerender(<VideoPreview src="blob:promo" canComment onComment={onComment} onSelectionChange={onSelectionChange} selection={{ start: 12, end: 15 }} />);
    fireEvent.click(screen.getByRole('button', { name: /Comment on 0:12–0:15/ }));
    expect(onComment).toHaveBeenLastCalledWith({ start: 12, end: 15 });
    fireEvent.keyDown(screen.getByRole('toolbar'), { key: 'Escape' });
    expect(onSelectionChange).toHaveBeenLastCalledWith(null);
  });

  it('shows the comment markers, and a marker seeks to its time', () => {
    const onMarker = vi.fn();
    const marker = { id: 't1', anchor: { kind: 'time', start: 12, end: 15 }, text: 'Slower here' };
    const { video } = setup({ markers: [marker], onMarker });
    const button = screen.getByRole('button', { name: /Slower here/ });
    fireEvent.click(button);
    expect(video.currentTime).toBe(12);
    expect(onMarker).toHaveBeenCalledWith(marker);
  });

  it('inserts a clip at the playhead or over the selection', () => {
    const onInsertClip = vi.fn();
    const { controllerRef, rerender } = setup({ onInsertClip });
    act(() => { controllerRef.current.seek(7); });
    fireEvent.click(screen.getByRole('button', { name: 'Insert clip at 0:07' }));
    expect(onInsertClip).toHaveBeenCalledWith({ start: 7 });
    rerender(<VideoPreview src="blob:promo" onInsertClip={onInsertClip} selection={{ start: 3, end: 6 }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Insert clip over 0:03–0:06' }));
    expect(onInsertClip).toHaveBeenLastCalledWith({ start: 3, end: 6 });
  });

  it('offers no insert without a handler', () => {
    setup();
    expect(screen.queryByRole('button', { name: /Insert clip/ })).toBeNull();
  });
});

describe('VideoPreview on a signed link', () => {
  it('keeps the playhead and playing when the same file comes back under a new link', () => {
    const { video, rerender, controllerRef } = setup({ src: 'https://draft.example/_t/a/promo.mp4', sourceKey: 'promo' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Play' })[1]);
    video.currentTime = 12;
    fireEvent.timeUpdate(video);
    rerender(<VideoPreview src="https://draft.example/_t/b/promo.mp4" sourceKey="promo" title="Promo" controllerRef={controllerRef} />);
    const reloaded = document.querySelector('video');
    paused = true;
    reloaded.currentTime = 0;
    fireEvent.timeUpdate(reloaded);
    act(() => { fireEvent.loadedMetadata(reloaded); });
    expect(reloaded.currentTime).toBe(12);
    expect(reloaded.play).toHaveBeenCalledTimes(2);
  });

  it('starts another file over', () => {
    const { video, rerender, controllerRef } = setup({ src: 'https://draft.example/_t/a/promo.mp4', sourceKey: 'promo' });
    video.currentTime = 12;
    fireEvent.timeUpdate(video);
    rerender(<VideoPreview src="https://draft.example/_t/c/promo-9x16.mp4" sourceKey="promo-9x16" title="Promo" controllerRef={controllerRef} />);
    const other = document.querySelector('video');
    other.currentTime = 0;
    act(() => { fireEvent.loadedMetadata(other); });
    expect(other.currentTime).toBe(0);
  });

  it('asks for a new link on a playback error before saying it failed', () => {
    const onSourceError = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
    const { video } = setup({ onSourceError });
    fireEvent.error(video);
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.error(video);
    expect(screen.getByRole('alert')).toHaveTextContent(/./);
    expect(onSourceError).toHaveBeenCalledTimes(2);
  });
});
