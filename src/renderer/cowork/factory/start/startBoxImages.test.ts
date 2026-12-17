import { describe, expect, it } from 'vitest';
import { linkedImages, mapThroughEdit, pastesOnlyImages, placeLink, withoutImageLinks } from './startBoxImages';

const png = new File([''], 'shot.png', { type: 'image/png' });
const untyped = new File([''], 'shot', { type: '' });

describe('pastesOnlyImages', () => {
  it('takes a paste whose files are all images by type', () => {
    expect(pastesOnlyImages({ kind: 'images', images: [png], others: [] })).toBe(true);
    expect(pastesOnlyImages({ kind: 'images', images: [png, untyped], others: [] })).toBe(false);
    expect(pastesOnlyImages({ kind: 'images', images: [png], others: [new File([''], 'a.pdf', { type: 'application/pdf' })] })).toBe(false);
    expect(pastesOnlyImages({ kind: 'notImages', files: [new File([''], 'a.pdf')] })).toBe(false);
    expect(pastesOnlyImages({ kind: 'none' })).toBe(false);
  });
});

describe('mapThroughEdit', () => {
  it('keeps a place before or at the edit, so the link lands before what was typed there', () => {
    expect(mapThroughEdit(3, 'abcdef', 'abcXdef')).toBe(3);
    expect(mapThroughEdit(1, 'abcdef', 'abcXdef')).toBe(1);
  });

  it('moves a place after the edit with the text after it', () => {
    expect(mapThroughEdit(5, 'abcdef', 'XYabcdef')).toBe(7);
    expect(mapThroughEdit(6, 'abcdef', 'abdef')).toBe(5);
  });

  it('loses a place inside text the edit replaced', () => {
    expect(mapThroughEdit(3, 'abcdef', 'xyz')).toBeNull();
    expect(mapThroughEdit(3, 'abcdef', 'abXYef')).toBeNull();
  });
});

describe('placeLink', () => {
  it('puts the link on a line of its own', () => {
    expect(placeLink('ab', 1, 'L')).toEqual({ text: 'a\nL\nb', end: 3, added: 3 });
    expect(placeLink('a\nb', 2, 'L')).toEqual({ text: 'a\nL\nb', end: 3, added: 2 });
    expect(placeLink('ab', 2, 'L')).toEqual({ text: 'ab\nL', end: 4, added: 2 });
    expect(placeLink('', 0, 'L')).toEqual({ text: 'L', end: 1, added: 1 });
  });
});

describe('withoutImageLinks and linkedImages', () => {
  const one = '![a](../images/a.png)';
  const two = '![b](../images/b.png)';

  it('removes the lines that hold only links, and the links from any other line', () => {
    expect(withoutImageLinks(`Fix it\n${one}\nSee ${two} here\n${two}`, [one, two])).toBe('Fix it\nSee  here');
    expect(withoutImageLinks('Fix it\n\nmore', [one])).toBe('Fix it\n\nmore');
  });

  it('counts the links the text still holds', () => {
    expect(linkedImages(`Fix ${one}`, [one, two])).toEqual([one]);
    expect(linkedImages('Fix', undefined)).toEqual([]);
  });
});
