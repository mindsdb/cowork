import { describe, expect, it } from 'vitest';
import {
  MAX_ONLINE_IMAGES,
  findOnlineImageUrls,
  onlineImageUrl,
  parseSrcset,
  rewriteOnlineImageUrls,
} from './onlineImages';

const A = 'https://example.com/logo.png';
const B = 'https://cdn.example.com/hero@2x.jpg';

describe('onlineImageUrl', () => {
  it('takes absolute https URLs only', () => {
    expect(onlineImageUrl(` ${A} `)).toBe(A);
    expect(onlineImageUrl('http://example.com/a.png')).toBe('');
    expect(onlineImageUrl('data:image/png;base64,AAAA')).toBe('');
    expect(onlineImageUrl('blob:https://x/1')).toBe('');
    expect(onlineImageUrl('img/a.png')).toBe('');
    expect(onlineImageUrl('//example.com/a.png')).toBe('');
    expect(onlineImageUrl('https://')).toBe('');
  });
});

describe('parseSrcset', () => {
  it('splits candidates with and without spaces after commas', () => {
    expect(parseSrcset(`${A} 1x,${B} 2x`)).toEqual([
      { url: A, descriptor: '1x' },
      { url: B, descriptor: '2x' },
    ]);
    expect(parseSrcset(`${A}, ${B} 800w`)).toEqual([
      { url: A, descriptor: '' },
      { url: B, descriptor: '800w' },
    ]);
  });
});

describe('findOnlineImageUrls', () => {
  it('finds <img src> and <img srcset>', () => {
    expect(findOnlineImageUrls(`<img src="${A}" srcset="${A} 1x, ${B} 2x">`)).toEqual([A, B]);
  });

  it('finds a <picture> <source srcset>', () => {
    const html = `<picture><source srcset="${B}" type="image/jpeg"><img src="fallback.png"></picture>`;
    expect(findOnlineImageUrls(html)).toEqual([B]);
  });

  it('finds an inline SVG <image href> and <image xlink:href>', () => {
    const html = `<svg><image href="${A}"/><image xlink:href='${B}' /></svg>`;
    expect(findOnlineImageUrls(html)).toEqual([A, B]);
  });

  it('finds url() in <style> blocks and style attributes', () => {
    const html = `<style>.hero { background: url("${A}") }</style>`
      + `<div style="background-image: url(${B})">x</div>`;
    expect(findOnlineImageUrls(html)).toEqual([B, A]);
  });

  it('decodes entities in an attribute', () => {
    const html = '<img src="https://example.com/a.png?w=1&amp;h=2">'
      + '<section style="background:url(&quot;https://example.com/b.png&quot;)"></section>';
    expect(findOnlineImageUrls(html)).toEqual(['https://example.com/a.png?w=1&h=2', 'https://example.com/b.png']);
  });

  it('ignores data:, blob:, http: and relative references, and non-image attributes', () => {
    const html = '<img src="data:image/png;base64,AAAA"><img src="blob:https://x/1">'
      + '<img src="http://example.com/a.png"><img src="img/a.png">'
      + '<a href="https://example.com/page">link</a><script src="https://cdn.example.com/x.js"></script>'
      + '<style>.a{background:url(img/b.png)}</style><p>url(https://example.com/text.png)</p>';
    expect(findOnlineImageUrls(html)).toEqual([]);
  });

  it('lists each URL once', () => {
    const html = `<img src="${A}"><img src='${A}'><div style="background:url(${A})"></div>`;
    expect(findOnlineImageUrls(html)).toEqual([A]);
  });

  it('stops at the cap', () => {
    const html = Array.from({ length: MAX_ONLINE_IMAGES + 5 }, (_, i) => `<img src="https://e.com/${i}.png">`).join('');
    const found = findOnlineImageUrls(html);
    expect(found).toHaveLength(MAX_ONLINE_IMAGES);
    expect(found[0]).toBe('https://e.com/0.png');
    expect(findOnlineImageUrls(html, { max: 3 })).toHaveLength(3);
  });
});

describe('rewriteOnlineImageUrls', () => {
  const map = new Map([[A, 'data:image/png;base64,AAA'], [B, 'data:image/jpeg;base64,BBB']]);

  it('rewrites every kind of reference', () => {
    const html = `<img src="${A}" alt="logo"><img srcset="${A} 1x,${B} 2x">`
      + `<picture><source srcset="${B}"></picture><svg><image xlink:href="${A}"/></svg>`
      + `<style>.h{background:url('${B}')}</style><div style='background:url("${A}")'></div>`;
    const out = rewriteOnlineImageUrls(html, map);
    expect(out).toBe(
      '<img src="data:image/png;base64,AAA" alt="logo">'
      + '<img srcset="data:image/png;base64,AAA 1x, data:image/jpeg;base64,BBB 2x">'
      + '<picture><source srcset="data:image/jpeg;base64,BBB"></picture>'
      + '<svg><image xlink:href="data:image/png;base64,AAA"/></svg>'
      + "<style>.h{background:url('data:image/jpeg;base64,BBB')}</style>"
      + '<div style=\'background:url("data:image/png;base64,AAA")\'></div>',
    );
  });

  it('re-escapes a double-quoted style attribute', () => {
    const html = '<div style="background:url(&quot;https://example.com/logo.png&quot;)"></div>';
    expect(rewriteOnlineImageUrls(html, map)).toBe(
      '<div style="background:url(&quot;data:image/png;base64,AAA&quot;)"></div>',
    );
  });

  it('leaves a URL with no replacement, and the rest of the page, exactly as written', () => {
    const html = `<!doctype html>\n<!-- keep -->\n<img  src="${A}"   class=x>\n<img src="https://other.example/x.png">`;
    const out = rewriteOnlineImageUrls(html, new Map([[A, 'data:image/png;base64,AAA']]));
    expect(out).toBe('<!doctype html>\n<!-- keep -->\n<img  src="data:image/png;base64,AAA"   class=x>\n<img src="https://other.example/x.png">');
    expect(rewriteOnlineImageUrls(html, new Map())).toBe(html);
  });
});
