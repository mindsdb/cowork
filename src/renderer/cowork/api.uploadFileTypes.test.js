// The server accepts documents, data files, common images and UTF-8 text, and
// answers 415 for the rest. The client says why, and keeps files it knows the
// server refuses out of the request.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const hostMock = vi.hoisted(() => ({
  isWeb: true,
  isElectron: false,
  getApiOrigin: () => 'http://127.0.0.1:26866',
  getAccessToken: vi.fn(async () => null),
}));
vi.mock('../platform/host', async (importOriginal) => ({
  ...(await importOriginal()),
  host: hostMock,
}));

vi.mock('./lib/analytics', () => ({ setAntonInstallId: vi.fn() }));

import { uploadAttachments, uploadProjectFiles } from './api';
import { notUploadedSentence } from './lib/projectUploads';

const REFUSED_DETAIL = 'data.dat is not a supported file type. Upload a document, an image, or a text file.';
const file = (name) => new File(['x'], name);
const sentNames = (fetchMock) => fetchMock.mock.calls.flatMap(([, opts]) => opts.body.getAll('files').map((f) => f.name));

let fetchMock;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const answer415 = () => new Response(JSON.stringify({ detail: REFUSED_DETAIL }), {
  status: 415,
  headers: { 'Content-Type': 'application/json' },
});

describe('uploadAttachments', () => {
  it("shows the server's sentence when it refuses a file's type", async () => {
    fetchMock.mockResolvedValue(answer415());

    const err = await uploadAttachments([file('data.dat')], { projectName: 'general', sessionId: 'conv-a' }).catch((e) => e);

    expect(err.message).toBe(REFUSED_DETAIL);
    expect(err.status).toBe(415);
  });

  it.each(['archive.zip', 'setup.exe', 'logo.svg', 'BUNDLE.ZIP'])('refuses %s without uploading anything', async (name) => {
    const err = await uploadAttachments([file('notes.md'), file(name)], { projectName: 'general', sessionId: 'conv-a' }).catch((e) => e);

    expect(err.message).toBe(`Files not uploaded: ${name}. Archives, executables and SVG images aren’t supported.`);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uploads code, Markdown and PDF files', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify([{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }]), { status: 200 }));

    const uploaded = await uploadAttachments([file('index.ts'), file('README.md'), file('deck.pdf')], { projectName: 'general', sessionId: 'conv-a' });

    expect(uploaded.map((a) => a.id)).toEqual(['a1', 'a2', 'a3']);
    expect(sentNames(fetchMock)).toEqual(['index.ts', 'README.md', 'deck.pdf']);
  });
});

describe('uploadProjectFiles', () => {
  it("shows the server's sentence when it refuses a file's type", async () => {
    fetchMock.mockResolvedValue(answer415());

    const err = await uploadProjectFiles('general', [file('data.dat')]).catch((e) => e);

    expect(err.message).toBe(REFUSED_DETAIL);
    expect(err.status).toBe(415);
  });

  it('uploads the other files and names the ones it kept back', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ results: [{ name: 'main.py', ok: true, size: 1 }] }), { status: 200 }));

    const response = await uploadProjectFiles('general', [file('main.py'), file('tools.7z'), file('logo.svg')]);

    expect(sentNames(fetchMock)).toEqual(['main.py']);
    expect(notUploadedSentence(response)).toBe('Files not uploaded: tools.7z, logo.svg. Archives, executables and SVG images aren’t supported.');
  });

  it('sends no request when every file is refused', async () => {
    const response = await uploadProjectFiles('general', [file('app.dmg')]);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(notUploadedSentence(response)).toBe('Files not uploaded: app.dmg. Archives, executables and SVG images aren’t supported.');
  });
});
