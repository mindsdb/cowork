import { describe, expect, it } from 'vitest';

import { setIntrinsicSize, withIntrinsicSize } from './svgIntrinsicSize';

const NS = 'xmlns="http://www.w3.org/2000/svg"';
const parse = (markup: string) => new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;

describe('withIntrinsicSize', () => {
  it.each([
    ['an mmdc export, width 100% and no height', `<svg ${NS} width="100%" viewBox="0 0 1200 600" style="max-width: 1200px;">`],
    ['a viewBox alone', `<svg ${NS} viewBox="0 0 1200 600">`],
    ['an auto width and a percentage height', `<svg ${NS} width="auto" height="50%" viewBox="0,0,1200,600">`],
  ])('sizes %s from its viewBox and keeps the drawing', (_label, open) => {
    const sized = parse(withIntrinsicSize(`${open}<rect width="1200" height="600" fill="#3a6ea5"/></svg>`));
    expect(sized.getAttribute('width')).toBe('1200');
    expect(sized.getAttribute('height')).toBe('600');
    expect(sized.getAttribute('viewBox')).toMatch(/1200.600/);
    expect(sized.querySelector('rect')?.getAttribute('fill')).toBe('#3a6ea5');
  });

  it('keeps a fractional viewBox size and a viewBox that starts away from the origin', () => {
    const sized = parse(withIntrinsicSize(`<svg ${NS} width="100%" viewBox="-8 -5.5 650.5 210"/>`));
    expect([sized.getAttribute('width'), sized.getAttribute('height')]).toEqual(['650.5', '210']);
  });

  it.each([
    ['a set width and height', `<svg ${NS} width="300" height="150" viewBox="0 0 1200 600"/>`],
    ['a set height', `<svg ${NS} width="100%" height="400" viewBox="0 0 1200 600"/>`],
    ['no viewBox', `<svg ${NS} width="100%"/>`],
    ['a viewBox of three numbers', `<svg ${NS} width="100%" viewBox="0 0 1200"/>`],
    ['a viewBox with no width', `<svg ${NS} width="100%" viewBox="0 0 0 600"/>`],
    ['a viewBox that is not numbers', `<svg ${NS} width="100%" viewBox="0 0 wide tall"/>`],
    ['a root that is not svg', '<html><body>1200 600</body></html>'],
    ['markup that does not parse', `<svg ${NS} width="100%" viewBox="0 0 1200 600"><rect></svg>`],
  ])('keeps the markup as it is for %s', (_label, markup) => {
    expect(withIntrinsicSize(markup)).toBe(markup);
  });
});

describe('setIntrinsicSize', () => {
  it('answers whether it changed the root', () => {
    const responsive = parse(`<svg ${NS} width="100%" viewBox="0 0 40 20"/>`);
    expect(setIntrinsicSize(responsive)).toBe(true);
    expect(setIntrinsicSize(responsive)).toBe(false);
    expect([responsive.getAttribute('width'), responsive.getAttribute('height')]).toEqual(['40', '20']);
  });
});
