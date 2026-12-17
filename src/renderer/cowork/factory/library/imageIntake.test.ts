import { afterEach, describe, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { LIBRARY_MAX_FILE_BYTES } from '../../../../shared/factory-contract';
import {
  droppedImageFiles, imageAltText, imageLink, imageRefusalText, imageSize, imageWords, overImageLimit, pastedImageFiles,
  pastesOnlyImages, storeProjectImage, uploadPastedImage, type ProjectImageResult,
} from './imageIntake';

vi.mock('../../api', async importOriginal => ({
  ...await importOriginal<typeof import('../../api')>(),
  authFetch: vi.fn(),
  BASE: 'http://localhost/api/v1',
}));

afterEach(() => {
  vi.resetAllMocks();
});

const LINK = '../images/0123456789abcdef0123456789abcdef.png';
const KB = 1024;
const MB = 1024 * 1024;

/* A file of `size` bytes. The bytes stay small; the size is what the intake reads. */
function image(name: string, size: number, type = 'image/png'): File {
  const file = new File([new Uint8Array(8)], name, { type });
  Object.defineProperty(file, 'size', { value: size });
  return file;
}

const pdf = () => new File(['%PDF'], 'notes.pdf', { type: 'application/pdf' });

/* A transfer as Chromium fills a paste's clipboard or a drop's
   dataTransfer: each file as a file item and in `files`, each string as a
   string item, and every type in `types`. */
function transfer(files: readonly File[], strings: Record<string, string> = {}): DataTransfer {
  const items = [
    ...files.map(file => ({ kind: 'file', type: file.type, getAsFile: () => file, getAsString: () => {} })),
    ...Object.keys(strings).map(type => ({ kind: 'string', type, getAsFile: () => null, getAsString: () => {} })),
  ];
  return {
    files, items, types: [...(files.length > 0 ? ['Files'] : []), ...Object.keys(strings)],
    getData: (type: string) => strings[type] ?? '',
  } as unknown as DataTransfer;
}

describe('pastedImageFiles and droppedImageFiles', () => {
  const shot = image('shot.png', KB);

  it('give no files for a transfer of text alone, so the surface\'s own paste or drop takes it', () => {
    const text = transfer([], { 'text/plain': 'Retry once.', 'text/html': '<p>Retry once.</p>' });
    expect(pastedImageFiles(text)).toEqual({ kind: 'none' });
    expect(droppedImageFiles(text)).toEqual({ kind: 'none' });
    expect(pastedImageFiles(null)).toEqual({ kind: 'none' });
    expect(droppedImageFiles(null)).toEqual({ kind: 'none' });
  });

  it('give the images of a transfer of images alone, in order', () => {
    const second = image('second.png', 2 * KB, 'image/jpeg');
    const expected = { kind: 'images', images: [shot, second], others: [] };
    expect(pastedImageFiles(transfer([shot, second]))).toEqual(expected);
    expect(droppedImageFiles(transfer([shot, second]))).toEqual(expected);
  });

  it('give the image of a browser\'s image copy, whose HTML holds only the <img>', () => {
    const copy = transfer([shot], { 'text/html': '<meta charset="utf-8"><img src="https://example.com/shot.png">' });
    expect(pastedImageFiles(copy)).toEqual({ kind: 'images', images: [shot], others: [] });
    expect(droppedImageFiles(copy)).toEqual({ kind: 'images', images: [shot], others: [] });
  });

  it('give the image of a Finder copy, whose text is only the file\'s name', () => {
    expect(pastedImageFiles(transfer([shot], { 'text/plain': 'shot.png' }))).toEqual({ kind: 'images', images: [shot], others: [] });
  });

  it('leave a paste whose text the user copied beside its picture, as a spreadsheet\'s cells, to the surface, but give a drop\'s files', () => {
    const cells = transfer([shot], { 'text/plain': 'Region\tSales\nEast\t10', 'text/html': '<table><tr><td>East</td></tr></table>' });
    expect(pastedImageFiles(cells)).toEqual({ kind: 'none' });
    expect(droppedImageFiles(cells)).toEqual({ kind: 'images', images: [shot], others: [] });
  });

  it('give the files of a transfer that holds no image as no images, for the surface to refuse', () => {
    const file = pdf();
    expect(pastedImageFiles(transfer([file], { 'text/plain': 'notes.pdf' }))).toEqual({ kind: 'notImages', files: [file] });
    expect(droppedImageFiles(transfer([file]))).toEqual({ kind: 'notImages', files: [file] });
  });

  it('give the images of a transfer with a file beside them that is no image, and that file apart', () => {
    const file = pdf();
    expect(droppedImageFiles(transfer([shot, file]))).toEqual({ kind: 'images', images: [shot], others: [file] });
  });

  it('give a file with no type, as a drop from Finder can, as an image for the Library to read', () => {
    const untyped = image('shot', KB, '');
    expect(droppedImageFiles(transfer([untyped]))).toEqual({ kind: 'images', images: [untyped], others: [] });
  });

  it('give two screenshots that share a name once each, and one file that shows in both items and files once', () => {
    const second = image('shot.png', 3 * KB);
    expect(droppedImageFiles(transfer([shot, second, shot]))).toEqual({ kind: 'images', images: [shot, second], others: [] });
  });

  it('skip a dropped folder', () => {
    const folder = image('screenshots', 0, '');
    const dropped = transfer([folder, shot]);
    const items = (dropped.items as unknown as { webkitGetAsEntry?: () => { isDirectory: boolean } }[]);
    items[0].webkitGetAsEntry = () => ({ isDirectory: true });
    expect(droppedImageFiles(dropped)).toEqual({ kind: 'images', images: [shot], others: [] });
  });
});

describe('pastesOnlyImages', () => {
  const png = new File([''], 'shot.png', { type: 'image/png' });
  const untyped = new File([''], 'shot', { type: '' });

  it('takes a paste whose files are all images by type', () => {
    expect(pastesOnlyImages({ kind: 'images', images: [png], others: [] })).toBe(true);
    expect(pastesOnlyImages({ kind: 'images', images: [png, untyped], others: [] })).toBe(false);
    expect(pastesOnlyImages({ kind: 'images', images: [png], others: [new File([''], 'a.pdf', { type: 'application/pdf' })] })).toBe(false);
    expect(pastesOnlyImages({ kind: 'notImages', files: [new File([''], 'a.pdf')] })).toBe(false);
    expect(pastesOnlyImages({ kind: 'none' })).toBe(false);
  });
});

describe('overImageLimit', () => {
  it.each([
    [LIBRARY_MAX_FILE_BYTES, false],
    [LIBRARY_MAX_FILE_BYTES + 1, true],
  ])('reads %d bytes as over the limit: %s', (size, over) => {
    expect(overImageLimit(image('a.png', size))).toBe(over);
  });
});

describe('imageLink', () => {
  it('writes the Markdown link of a stored image, with the alt text of its file name', () => {
    expect(imageLink('ci-failure.png', LINK)).toBe(`![ci-failure](${LINK})`);
    expect(imageLink('a]b.png', LINK)).toBe(`![a\\]b](${LINK})`);
  });
});

describe('imageWords', () => {
  it('says an image "can be added", and names the size of one over the limit rounded up', () => {
    const words = imageWords();
    expect(words.tooLarge(10 * MB + 1)).toBe('That image is 10.1 MB. Images up to 10 MB can be added.');
    expect(words.unsupported).toBe('Only PNG, JPEG, GIF and WebP images can be added.');
    expect(words.failed('the disk is full')).toBe('Couldn’t save the image: the disk is full.');
    expect(words.failed(null)).toBe('Couldn’t save the image: something went wrong.');
    expect(words.saving).toBe('Saving image…');
    expect(words.stored('shot.png', 412 * KB)).toBe('shot.png · added · 412 KB');
    expect(words.notAtPrompt).toBe('The agent isn’t at its prompt. Add the image again when it is.');
    expect(words.agentGone).toBe('The agent stopped, so the image wasn’t added.');
  });

  it('asks before a change of project removes the links to images saved in the old one', () => {
    const { projectChange } = imageWords();
    expect(projectChange.title).toBe('Change the project?');
    expect(projectChange.body(1, 'Auth')).toBe('The text links 1 image saved in Auth. Changing the project removes those links.');
    expect(projectChange.body(3, 'Auth')).toBe('The text links 3 images saved in Auth. Changing the project removes those links.');
    expect([projectChange.confirm, projectChange.cancel]).toEqual(['Change and remove', 'Keep project']);
  });

  it('names each refusal in a line', () => {
    const words = imageWords();
    const file = image('a.png', Math.round(14.2 * MB));
    expect(imageRefusalText({ ok: false, refusal: 'too_large' }, file, words))
      .toBe('That image is 14.2 MB. Images up to 10 MB can be added.');
    expect(imageRefusalText({ ok: false, refusal: 'unsupported' }, file, words)).toBe(words.unsupported);
    expect(imageRefusalText({ ok: false, refusal: 'failed', reason: 'the disk is full' }, file, words))
      .toBe('Couldn’t save the image: the disk is full.');
  });
});

describe('storeProjectImage', () => {
  const answered = (body: unknown, status: number) => vi.mocked(authFetch).mockResolvedValueOnce(Response.json(body, { status }));
  const file = image('a.png', KB);
  const stored = {
    path: 'images/0123456789abcdef0123456789abcdef.png', link: LINK, size: 8, media_type: 'image/png',
    absolute_path: '/Users/me/Factory Library/auth/images/0123456789abcdef0123456789abcdef.png',
  };

  it('answers the link and the absolute path of a stored image', async () => {
    answered(stored, 201);
    await expect(storeProjectImage('auth', file)).resolves.toEqual({ ok: true, link: LINK, absolutePath: stored.absolute_path });
    expect(new URL(String(vi.mocked(authFetch).mock.calls[0][0])).pathname).toBe('/api/v1/factory/library/projects/auth/images');
  });

  it('sends nothing for an image over the limit', async () => {
    await expect(storeProjectImage('auth', image('huge.png', LIBRARY_MAX_FILE_BYTES + 1)))
      .resolves.toEqual({ ok: false, refusal: 'too_large' });
    expect(authFetch).not.toHaveBeenCalled();
  });

  it.each([
    [{ detail: { error: 'too_large', max_bytes: 10 * MB } }, 413, { ok: false, refusal: 'too_large' }],
    [{ detail: { error: 'unsupported_image' } }, 415, { ok: false, refusal: 'unsupported' }],
    [{ detail: { error: 'disk_full' } }, 507, { ok: false, refusal: 'failed', reason: 'the disk is full' }],
    [{ detail: 'window_proof_required' }, 403, { ok: false, refusal: 'failed', reason: 'this window can’t prove it may write' }],
    [{ detail: 'not_found' }, 404, { ok: false, refusal: 'failed', reason: 'the project no longer exists' }],
    [{ detail: { error: 'images_folder_missing' } }, 409, {
      ok: false, refusal: 'failed', reason: 'the project’s Library folder isn’t there',
    }],
    /* The router's own 404, from a sidecar older than the route. */
    [{ detail: 'Not Found' }, 404, {
      ok: false, refusal: 'failed', reason: 'the Library is older than this window and can’t save edits',
    }],
  ] satisfies [unknown, number, ProjectImageResult][])('reads %j with status %d', async (body, status, result) => {
    answered(body, status);
    await expect(storeProjectImage('auth', file)).resolves.toEqual(result);
  });

  it('reads a stored answer with no absolute path as a failure', async () => {
    answered({ ...stored, absolute_path: '' }, 201);
    await expect(storeProjectImage('auth', file)).resolves.toEqual({
      ok: false, refusal: 'failed', reason: 'something went wrong',
    });
  });

  it('reads a request with no answer as Cowork not reaching the Library', async () => {
    vi.mocked(authFetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(storeProjectImage('auth', file)).resolves.toEqual({
      ok: false, refusal: 'failed', reason: 'Cowork can’t reach the Library',
    });
  });
});

describe('imageAltText', () => {
  it.each([
    ['ci-failure.png', 'ci-failure'],
    ['my.photo.jpeg', 'my.photo'],
    ['.png', 'image'],
    ['', 'image'],
    ['line\nbreak\r\nname.png', 'line break name'],
    ['line separator name.png', 'line separator name'],
    /* Two names with a backtick each would open one code span across both links. */
    ['run`42.png', 'run\\`42'],
    ['a<b>c.png', 'a\\<b\\>c'],
    ['a*b_c~d$e.png', 'a\\*b\\_c\\~d\\$e'],
  ])('reads %j as %j', (name, alt) => {
    expect(imageAltText(name)).toBe(alt);
  });
});

describe('imageSize', () => {
  it.each([
    [412 * KB, 'en', 'nearest', { unit: 'kilobytes', value: '412' }],
    /* Kilobytes take no decimal. */
    [307_812, 'en', 'nearest', { unit: 'kilobytes', value: '301' }],
    [4, 'en', 'nearest', { unit: 'kilobytes', value: '1' }],
    /* Kilobytes that round to 1024 read as megabytes. */
    [1_048_575, 'en', 'nearest', { unit: 'megabytes', value: '1' }],
    [Math.round(14.2 * MB), 'en', 'nearest', { unit: 'megabytes', value: '14.2' }],
    [10 * MB, 'en', 'nearest', { unit: 'megabytes', value: '10' }],
    [Math.round(1.5 * MB), 'de', 'nearest', { unit: 'megabytes', value: '1,5' }],
    [10 * MB + 1, 'en', 'up', { unit: 'megabytes', value: '10.1' }],
    [10 * MB, 'en', 'up', { unit: 'megabytes', value: '10' }],
    [Math.round(14.2 * MB), 'en', 'up', { unit: 'megabytes', value: '14.2' }],
  ] as const)('names %d bytes in %s, rounded to the %s', (bytes, locale, rounding, size) => {
    expect(imageSize(bytes, locale, rounding)).toEqual(size);
  });
});

describe('uploadPastedImage', () => {
  const answered = (body: unknown, status: number) => vi.mocked(authFetch).mockResolvedValueOnce(Response.json(body, { status }));
  const file = image('a.png', KB);

  it('answers the link of a stored image', async () => {
    answered({ path: 'images/x.png', link: LINK, size: 8, media_type: 'image/png' }, 201);
    await expect(uploadPastedImage('pg_1', file)).resolves.toEqual({ ok: true, link: LINK });
  });

  it.each([
    [{ detail: { error: 'too_large', max_bytes: 10 * MB } }, 413, { ok: false, refusal: 'too_large' }],
    [{ detail: { error: 'unsupported_image' } }, 415, { ok: false, refusal: 'unsupported' }],
    [{ detail: { error: 'disk_full' } }, 507, { ok: false, refusal: 'failed', reason: 'the disk is full' }],
    [{ detail: 'window_proof_required' }, 403, { ok: false, refusal: 'failed', reason: 'this window can’t prove it may write' }],
    [{ detail: 'not_found' }, 404, { ok: false, refusal: 'failed', reason: 'the page no longer exists' }],
    [{ detail: { error: 'images_folder_link' } }, 409, { ok: false, refusal: 'failed', reason: 'the project’s images folder is a link' }],
    [{ detail: { error: 'images_folder_read_only' } }, 409, {
      ok: false, refusal: 'failed', reason: 'the project’s images folder is read-only',
    }],
    [{ detail: { error: 'images_folder_not_a_folder' } }, 409, {
      ok: false, refusal: 'failed', reason: 'the project’s images folder is a file, not a folder',
    }],
    /* The project's own Library folder, where its pasted images go, is away. */
    [{ detail: { error: 'images_folder_missing' } }, 409, {
      ok: false, refusal: 'failed', reason: 'the project’s Library folder isn’t there',
    }],
    /* The router's own 404, from a sidecar older than the route. */
    [{ detail: 'Not Found' }, 404, {
      ok: false, refusal: 'failed', reason: 'the Library is older than this window and can’t save edits',
    }],
  ])('reads %j with status %d', async (body, status, result) => {
    answered(body, status);
    await expect(uploadPastedImage('pg_1', file)).resolves.toEqual(result);
  });

  it('reads a request with no answer as Cowork not reaching the Library', async () => {
    vi.mocked(authFetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(uploadPastedImage('pg_1', file)).resolves.toEqual({
      ok: false, refusal: 'failed', reason: 'Cowork can’t reach the Library',
    });
  });

  it('reads an upload whose wait ran out as the Library not answering in time', async () => {
    vi.mocked(authFetch).mockRejectedValueOnce(new DOMException('signal timed out', 'TimeoutError'));
    await expect(uploadPastedImage('pg_1', file)).resolves.toEqual({
      ok: false, refusal: 'failed', reason: 'the Library didn’t answer in time',
    });
  });
});
