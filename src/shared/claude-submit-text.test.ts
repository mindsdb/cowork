import { describe, expect, it } from 'vitest';
import { readSubmitVectors } from '../../tests/helpers/claudeSubmitVectors';
import { promptDigest, submittedText } from './claude-submit-text';

const VECTORS = readSubmitVectors();

describe('the text Claude Code submits', () => {
  it('reads every shared vector as the sidecar does', () => {
    expect(VECTORS).toHaveLength(23);
    for (const vector of VECTORS) {
      expect(submittedText(vector.input), JSON.stringify(vector.input)).toBe(vector.submitted);
      expect(promptDigest(vector.input), JSON.stringify(vector.input)).toBe(vector.digest);
    }
  });

  it('turns every line break into a line feed, a CR LF into one', () => {
    expect(submittedText('a\r\nb\rc\vd\fe\u0085f\u2028g\u2029h')).toBe('a\nb\nc\nd\ne\nf\ng\nh');
    expect(submittedText('a\r\r\nb')).toBe('a\n\nb');
  });

  it('keeps tab and line feed, and removes other controls, format, private-use and hidden characters', () => {
    expect(submittedText('a\tb\nc\x00\x1b\x7f\x9b')).toBe('a\tb\nc');
    expect(submittedText('soft\u00ADhyphen\u200Bzero\u2060joiner\uFEFFbom\u{E0041}tag\u{F0000}private\uE000use'))
      .toBe('softhyphenzerojoinerbomtagprivateuse');
  });

  /* The three runtimes carry different Unicode versions, so a rule on
     unassigned code points would make their digests differ. */
  it('keeps code points no Unicode version this runtime knows assigns, and newer emoji', () => {
    expect(submittedText('un\u0378assigned')).toBe('un\u0378assigned');
    expect(submittedText('Swap \u{1FAE9} now')).toBe('Swap \u{1FAE9} now');
  });

  it('turns a lone surrogate into U+FFFD and keeps a pair', () => {
    expect(submittedText('lone\uD800surrogate')).toBe('lone\uFFFDsurrogate');
    expect(submittedText('low\uDC00first')).toBe('low\uFFFDfirst');
    expect(submittedText('end\uD83D')).toBe('end\uFFFD');
    expect(submittedText('pair \u{1F634}')).toBe('pair \u{1F634}');
  });

  it('digests a tab as a space, without the spaces and line feeds at either end', () => {
    expect(promptDigest(' \n go\ton \n ')).toBe(promptDigest('go on'));
    expect(promptDigest('\tgo on')).toBe(promptDigest('go on'));
    expect(promptDigest('go on.')).not.toBe(promptDigest('go on'));
    expect(promptDigest('go on')).toMatch(/^[0-9a-f]{64}$/);
  });

  /* Claude Code submits a no-break or ideographic space at an end as it is,
     so a digest that trimmed every blank would match a prompt that differs. */
  it('keeps every other blank at either end of a digest', () => {
    for (const blank of ['\u00A0', '\u3000', '\u2003', '\u202F']) {
      expect(promptDigest(`go on${blank}`), JSON.stringify(blank)).not.toBe(promptDigest('go on'));
      expect(promptDigest(`${blank}go on`), JSON.stringify(blank)).not.toBe(promptDigest('go on'));
    }
  });
});
