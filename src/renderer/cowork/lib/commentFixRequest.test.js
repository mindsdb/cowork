import { describe, expect, it } from 'vitest';
import { commentFixMessage, MAX_REQUEST_CHARS } from './commentFixRequest';

const thread = (selector, text, replies = []) => ({ id: 't1', selector, payload: { text, replies: replies.map((r) => ({ text: r })) } });
const IMAGE = '0123456789abcdef0123456789abcdef.png';

describe('commentFixMessage', () => {
  it('names the element and quotes the thread, words only', () => {
    const message = commentFixMessage(thread('main > h2:nth-of-type(2)', `Make this bigger\n\n![s.png](cowork-image:${IMAGE})`, ['and bold']));
    expect(message).toBe('Address this comment on the element `main > h2:nth-of-type(2)`:\n> Make this bigger\n> and bold');
  });

  it('quotes the text a text comment is on', () => {
    const selector = JSON.stringify({ type: 'text-range', path: 'index.html', start: 1, end: 5, quote: 'Q3  revenue' });
    expect(commentFixMessage(thread(selector, 'Wrong number'))).toBe('Address this comment on the text “Q3 revenue”:\n> Wrong number');
  });

  it('quotes the words a doc comment was made on, and says no more for one on whole blocks', () => {
    const quoted = JSON.stringify({ type: 'doc-block', tab: 't_1', blocks: ['b_1'], quote: 'Acme  is the pick' });
    expect(commentFixMessage(thread(quoted, 'Name a runner-up'))).toBe('Address this comment on the text “Acme is the pick”:\n> Name a runner-up');
    const bare = JSON.stringify({ type: 'doc-block', tab: 't_1', blocks: ['b_1'], quote: '' });
    expect(commentFixMessage(thread(bare, 'Shorter'))).toBe('Address this comment on the artifact:\n> Shorter');
  });

  it('on a doc, says no more for a shared-page comment on a block than for one on whole blocks', () => {
    expect(commentFixMessage(thread('#blk-b_1 > strong', 'Shorter'), { doc: true }))
      .toBe('Address this comment on the artifact:\n> Shorter');
    expect(commentFixMessage(thread('main > h1', 'Shorter'), { doc: true }))
      .toBe('Address this comment on the element `main > h1`:\n> Shorter');
  });

  it('names the element for a #blk- path outside a doc', () => {
    expect(commentFixMessage(thread('#blk-b_1 > strong', 'Shorter')))
      .toBe('Address this comment on the element `#blk-b_1 > strong`:\n> Shorter');
  });

  it('speaks of the whole artifact for a general comment', () => {
    expect(commentFixMessage(thread(null, 'Too long'))).toBe('Address this comment on the artifact:\n> Too long');
  });

  it('fits the bar request cap', () => {
    expect(commentFixMessage(thread(null, 'x'.repeat(10000))).length).toBe(MAX_REQUEST_CHARS);
  });

  it('names the time a video comment is at, and its scenes (ENG-6072)', () => {
    const scenes = [{ id: 'a', start: 10, end: 20, label: 'Features' }];
    const range = JSON.stringify({ kind: 'time', start: 12, end: 15 });
    expect(commentFixMessage(thread(range, 'Too fast'), { scenes }))
      .toBe('At 0:12–0:15 (scene: Features), address this comment:\n> Too fast');
    const moment = JSON.stringify({ kind: 'time', start: 42 });
    expect(commentFixMessage(thread(moment, 'Typo'), { scenes })).toBe('At 0:42, address this comment:\n> Typo');
  });

  it('leaves the time to the server when the anchor goes with the request', () => {
    const range = JSON.stringify({ kind: 'time', start: 12, end: 15 });
    expect(commentFixMessage(thread(range, 'Too fast'), { scopedElsewhere: true })).toBe('Address this comment:\n> Too fast');
    // Only a time comment: another anchor still says where it is.
    expect(commentFixMessage(thread('main > h2', 'Bigger'), { scopedElsewhere: true }))
      .toBe('Address this comment on the element `main > h2`:\n> Bigger');
  });
});
