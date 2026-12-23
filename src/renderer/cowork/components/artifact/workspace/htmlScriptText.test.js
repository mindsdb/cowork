import { describe, expect, it } from 'vitest';
import { decodeLiteral, escapeForLiteral, scanStringLiterals } from './htmlScriptText';

const values = (code) => scanStringLiterals(code).map((l) => [l.quote, l.raw]);
const wholes = (code) => scanStringLiterals(code).map((l) => l.whole);

describe('scanStringLiterals', () => {
  it('finds quoted strings with their content offsets', () => {
    const code = `const slides = [{ title: "Bitcoin fell", sub: 'Dec 1–6' }];`;
    const found = scanStringLiterals(code);
    expect(found.map((l) => code.slice(l.start, l.end))).toEqual(['Bitcoin fell', 'Dec 1–6']);
    expect(found.map((l) => l.quote)).toEqual(['"', "'"]);
  });

  it('keeps escaped quotes inside a string', () => {
    expect(values(`x = 'Anthropic\\'s shares'; y = "a \\"b\\""`)).toEqual([["'", "Anthropic\\'s shares"], ['"', 'a \\"b\\"']]);
  });

  it('skips comments and regular expressions, quotes in them included', () => {
    expect(values(`// it's a "note"\n/* 'no' */ const re = /["']/g; const t = 'yes';`)).toEqual([["'", 'yes']]);
    expect(values(`return /'/.test(s) ? "a" : "b"`)).toEqual([['"', 'a'], ['"', 'b']]);
  });

  it('tells division from a regular expression', () => {
    expect(values(`const half = total / 2; const s = 'a/b'; const q = x / y / 'z'.length;`)).toEqual([["'", 'a/b'], ["'", 'z']]);
  });

  it('splits a template literal at its holes and scans the code in them', () => {
    const code = 'el.innerHTML = `<h1>${s.title}</h1><p>${s.n > 1 ? "many" : `one ${"x"}`}</p>`;';
    expect(values(code)).toEqual([
      ['`', '<h1>'], ['`', '</h1><p>'], ['"', 'many'], ['`', 'one '], ['"', 'x'], ['`', ''], ['`', '</p>'],
    ]);
  });

  it('says which literals are whole, and which are pieces beside a hole', () => {
    expect(wholes('a = "x"; b = `y`; c = `p ${q} r`;')).toEqual([true, true, false, false]);
  });

  it('keeps braces of code in a hole apart from the hole', () => {
    expect(values('`a ${fn({ k: "v" })} b`')).toEqual([['`', 'a '], ['"', 'v'], ['`', ' b']]);
  });

  it('stops at code that never closes its string', () => {
    expect(values(`a = 'ok'; b = "never`)).toEqual([["'", 'ok']]);
  });
});

describe('decodeLiteral', () => {
  it('reads escapes the way JavaScript does', () => {
    expect(decodeLiteral("Anthropic\\'s\\nnext \\u2014 \\x41\\u{1F600}")).toBe("Anthropic's\nnext — A\u{1F600}");
  });

  it('cannot read a broken or legacy escape', () => {
    expect(decodeLiteral('\\u12')).toBeNull();
    expect(decodeLiteral('\\1')).toBeNull();
  });
});

describe('escapeForLiteral', () => {
  it('writes text a literal decodes back to exactly, for every quote', () => {
    const text = 'It\'s "new" \\ `here` ${not} </script> line\nbreak';
    for (const quote of ["'", '"', '`']) {
      const written = escapeForLiteral(text, quote);
      expect(new Function(`return ${quote}${written}${quote};`)()).toBe(text);
      expect(written).not.toMatch(/<\/script/i);
    }
  });
});
