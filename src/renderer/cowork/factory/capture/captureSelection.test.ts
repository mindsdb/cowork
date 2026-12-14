import { afterEach, describe, expect, it } from 'vitest';
import { captureSelection } from './captureSelection';

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = '';
});

/* The Chat view's root, as the hosted Chat renders it: its session and its
   agent's name on the root. */
const CHAT = `<div data-factory-key-view="">
  <div data-testid="hosted-chat" data-session="sess-12" data-agent="build-12">
    <p id="message">The cookie parser throws on an empty Set-Cookie header.</p>
    <textarea id="composer">run the login test 50 times</textarea>
  </div>
  <p id="elsewhere">Run the login test 50 times before review.</p>
  <div class="xterm"><span id="terminal">$ make test</span></div>
</div>
<p id="outside">Cowork's own page.</p>`;

function selectText(id: string, start = 0, end?: number) {
  const text = document.getElementById(id)!.firstChild as Text;
  const range = document.createRange();
  range.setStart(text, start);
  range.setEnd(text, end ?? text.length);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

describe('captureSelection', () => {
  it("quotes a selection in an agent's Chat with its session as the origin", () => {
    document.body.innerHTML = CHAT;
    selectText('message', 4, 25);
    expect(captureSelection()).toEqual({
      quote: 'cookie parser throws',
      origin: { page_id: null, session_id: 'sess-12', url: null, line: null },
      sourceLabel: 'From build-12’s chat',
    });
  });

  it("quotes a selection elsewhere in Factory's view with no origin", () => {
    document.body.innerHTML = CHAT;
    selectText('elsewhere');
    expect(captureSelection()).toEqual({ quote: 'Run the login test 50 times before review.', origin: null, sourceLabel: null });
  });

  it("answers nothing for no selection, a collapsed one, a field, a terminal, or text outside Factory's view", () => {
    document.body.innerHTML = CHAT;
    expect(captureSelection()).toBeNull();
    selectText('elsewhere', 3, 3);
    expect(captureSelection()).toBeNull();
    selectText('composer');
    expect(captureSelection()).toBeNull();
    selectText('terminal');
    expect(captureSelection()).toBeNull();
    selectText('outside');
    expect(captureSelection()).toBeNull();
  });

  it('answers nothing for a selection of whitespace alone', () => {
    document.body.innerHTML = '<div data-factory-key-view=""><p id="blank">   </p></div>';
    selectText('blank');
    expect(captureSelection()).toBeNull();
  });
});
