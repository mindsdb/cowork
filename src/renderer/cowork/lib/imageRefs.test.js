// ENG-5498: numbered `[image N]` references to a draft's images.
import { describe, it, expect } from 'vitest';
import {
  imageRefNumbers,
  imageRefNumbersForAdded,
  imageRefText,
  insertImageRefs,
  isImageRefAttachment,
  removeImageRef,
} from './imageRefs';

const pending = (id, type, name = `${id}.bin`) => ({
  id, source: 'file', name, mime: type || undefined, pendingFile: new File(['x'], name, { type }),
});
const png = (id) => pending(id, 'image/png', `${id}.png`);
const pdf = (id) => pending(id, 'application/pdf', `${id}.pdf`);

describe('isImageRefAttachment', () => {
  it('counts image/* files, pending or uploaded', () => {
    expect(isImageRefAttachment(png('a'))).toBe(true);
    expect(isImageRefAttachment({ id: 'u', mime: 'image/jpeg' })).toBe(true);
    expect(isImageRefAttachment(pdf('b'))).toBe(false);
  });

  it('reads the type the upload will carry, the File\'s, over the chip\'s mime', () => {
    const odd = { ...pending('c', 'image/gif'), mime: 'application/octet-stream' };
    expect(isImageRefAttachment(odd)).toBe(true);
  });

  it('never counts Drive or Notion picks, which are not sent as attachment ids', () => {
    expect(isImageRefAttachment({ id: 'g', source: 'gdrive', mime: 'image/png' })).toBe(false);
    expect(isImageRefAttachment({ id: 'n', source: 'notion', mime: 'image/png' })).toBe(false);
    expect(isImageRefAttachment(null)).toBe(false);
  });
});

describe('imageRefNumbers', () => {
  it('numbers images by attach order and skips other files', () => {
    const numbers = imageRefNumbers([png('a'), pdf('b'), png('c'), { id: 'g', source: 'gdrive', mime: 'image/png' }, png('d')]);
    expect([...numbers]).toEqual([['a', 1], ['c', 2], ['d', 3]]);
  });

  it('numbers new images after the ones already in the draft', () => {
    expect(imageRefNumbersForAdded([png('a'), pdf('b')], [pdf('c'), png('d'), png('e')])).toEqual([2, 3]);
    expect(imageRefNumbersForAdded([png('a')], undefined)).toEqual([]);
  });

  it('writes the reference in English', () => {
    expect(imageRefText(4)).toBe('[image 4]');
  });
});

describe('insertImageRefs', () => {
  it('inserts several at once with a trailing space, caret after them', () => {
    expect(insertImageRefs('', 0, [1, 2])).toEqual({ text: '[image 1] [image 2] ', caret: 20 });
  });

  it('adds a leading space after a non-space character', () => {
    expect(insertImageRefs('put', 3, [1])).toEqual({ text: 'put [image 1] ', caret: 14 });
    expect(insertImageRefs('put ', 4, [1])).toEqual({ text: 'put [image 1] ', caret: 14 });
  });

  it('inserts mid-text at the caret, reusing a space already after it', () => {
    const out = insertImageRefs('put on the slide', 3, [2]);
    expect(out.text).toBe('put [image 2] on the slide');
    expect(out.text.slice(0, out.caret)).toBe('put [image 2] ');
  });

  it('adds nothing without numbers, and clamps a caret past the end', () => {
    expect(insertImageRefs('hi', 2, [])).toEqual({ text: 'hi', caret: 2 });
    expect(insertImageRefs('hi', 99, [1]).text).toBe('hi [image 1] ');
  });
});

describe('removeImageRef', () => {
  it('renumbers later references in one pass, without collisions', () => {
    const out = removeImageRef('[image 1] then [image 2] and [image 3]', 1, 0);
    expect(out.text).toBe('then [image 1] and [image 2]');
  });

  it('drops every reference to the removed image with one adjacent space', () => {
    expect(removeImageRef('a [image 2] b [image 2]', 2, 0).text).toBe('a b');
    expect(removeImageRef('[image 1] [image 2]', 2, 0).text).toBe('[image 1]');
    expect(removeImageRef('x[image 1]y', 1, 0).text).toBe('xy');
  });

  it('leaves earlier references and other text alone', () => {
    expect(removeImageRef('[image 1] and [image 3]', 2, 0).text).toBe('[image 1] and [image 2]');
    expect(removeImageRef('no refs here', 1, 4)).toEqual({ text: 'no refs here', caret: 4 });
  });

  it('keeps the caret in the same place in the text', () => {
    const text = '[image 1] put [image 2] here|';
    const caret = text.indexOf('|');
    const out = removeImageRef(text, 1, caret);
    expect(out.text).toBe('put [image 1] here|');
    expect(out.text.slice(out.caret)).toBe('|');
  });

  it('parks a caret inside a removed reference where it was', () => {
    const out = removeImageRef('ab [image 1] cd', 1, 6);
    expect(out).toEqual({ text: 'ab cd', caret: 3 });
  });

  it('handles two-digit numbers', () => {
    expect(removeImageRef('[image 10] [image 11]', 3, 0).text).toBe('[image 9] [image 10]');
  });
});
