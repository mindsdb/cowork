import { MAX_INPUT_SPANS, type WindowSpan } from '../../../../shared/factory-input';

type Origin = WindowSpan['origin'] | null;

/** A short-lived copy of the visible input and its origins. Replacements the
 * browser cannot locate exactly lose their marks. Nothing here is persisted. */
export class PromptDraft {
  value = '';
  private origins: Origin[] = [];

  reset(value = '') {
    this.value = value;
    this.origins = Array<Origin>(value.length).fill(null);
  }

  replace(start: number, end: number, inserted: string, origin: Origin) {
    this.value = this.value.slice(0, start) + inserted + this.value.slice(end);
    this.origins = [...this.origins.slice(0, start), ...Array<Origin>(inserted.length).fill(origin), ...this.origins.slice(end)];
  }

  /** Take the exact text sent by the composer, including its trustworthy marks. */
  submitted(value: string): PromptDraft {
    const sent = new PromptDraft();
    sent.reset(value.trim());
    if (value === this.value) {
      const start = value.length - value.trimStart().length;
      sent.origins = this.origins.slice(start, start + sent.value.length);
    }
    return sent;
  }

  restore(sent: PromptDraft) {
    const separator = this.value ? '\n' : '';
    this.origins = sent.origins.concat(separator ? [null] : [], this.origins);
    this.value = sent.value + separator + this.value;
  }

  spans(trim = false): WindowSpan[] {
    const spans: WindowSpan[] = [];
    const text = trim ? this.value.trim() : this.value;
    let offset = trim ? this.value.length - this.value.trimStart().length : 0;
    let index = 0;
    for (const point of text) {
      const origin = this.origins[offset];
      const previous = spans.at(-1);
      if (origin) {
        if (previous?.origin === origin && previous.end === index) previous.end++;
        else spans.push({ start: index, end: index + 1, origin });
      }
      if (spans.length > MAX_INPUT_SPANS) return [];
      index++;
      offset += point.length;
    }
    return spans;
  }
}

/** Native beforeinput provides the exact selection. Equal adjacent text
 * inserted by paste is otherwise indistinguishable from the typed copy. */
export function observeComposer(field: HTMLTextAreaElement, draft: PromptDraft): () => void {
  let keyboard: string | null = null;
  let composition = false;
  function keyDown(event: KeyboardEvent) {
    keyboard = event.isTrusted && !event.metaKey && !event.ctrlKey && !event.altKey ? event.key : null;
  }
  function keyUp() { keyboard = null; }
  function composing(event: CompositionEvent) { composition = event.isTrusted && event.type !== 'compositionend'; }
  let edit: { value: string; start: number; end: number; origin: Origin; inputType: string } | undefined;
  function before(event: Event) {
    const input = event as InputEvent;
    const origin = !input.isTrusted ? null
      : ((input.inputType === 'insertText' && keyboard !== null && input.data === keyboard)
         || (input.inputType === 'insertLineBreak' && keyboard === 'Enter')
         || (input.inputType === 'insertCompositionText' && composition)) ? 'typed'
      : input.inputType === 'insertFromPaste' ? 'pasted' : null;
    keyboard = null;
    edit = { value: field.value, start: field.selectionStart, end: field.selectionEnd, origin, inputType: input.inputType };
  }
  function after(event: Event) {
    const pending = edit;
    edit = undefined;
    if (!event.isTrusted || !pending || pending.inputType !== (event as InputEvent).inputType) {
      draft.reset(field.value);
      return;
    }
    if (draft.value !== pending.value) draft.reset(pending.value);
    let { start, end } = pending;
    if (start === end && pending.inputType.startsWith('delete')) {
      if (pending.inputType.endsWith('Backward')) start = field.selectionStart;
      else end += pending.value.length - field.value.length;
    }
    const prefix = pending.value.slice(0, start);
    const suffix = pending.value.slice(end);
    if (field.value.length < prefix.length + suffix.length || !field.value.startsWith(prefix) || !field.value.endsWith(suffix)) {
      draft.reset(field.value);
      return;
    }
    const inserted = field.value.slice(start, field.value.length - suffix.length);
    draft.replace(start, end, inserted, pending.origin);
  }
  field.addEventListener('keydown', keyDown);
  field.addEventListener('keyup', keyUp);
  field.addEventListener('blur', keyUp);
  field.addEventListener('compositionstart', composing);
  field.addEventListener('compositionend', composing);
  field.addEventListener('beforeinput', before);
  field.addEventListener('input', after);
  return () => {
    field.removeEventListener('keydown', keyDown);
    field.removeEventListener('keyup', keyUp);
    field.removeEventListener('blur', keyUp);
    field.removeEventListener('compositionstart', composing);
    field.removeEventListener('compositionend', composing);
    field.removeEventListener('beforeinput', before);
    field.removeEventListener('input', after);
  };
}

/* What xterm sends on its own, never from a key: focus in and out, mouse
   reports (POINTER_REPORT), and its answers to the program's queries
   (QUERY_ANSWER: device attributes, cursor position, device status, mode and
   window reports, OSC and DCS replies). None of them edits the line. A
   program that turns on focus reporting gets one each time the terminal
   gains or loses focus, so treating it as an unsupported edit would drop the
   typed marks of the next line. */
// eslint-disable-next-line no-control-regex -- terminal reports are escape sequences
const POINTER_REPORT = /^(?:\x1b\[[IO]|\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[M[\s\S]{3})$/;
// eslint-disable-next-line no-control-regex -- terminal reports are escape sequences
const QUERY_ANSWER = /^(?:\x1b\[[?>]?[\d;]*c|\x1b\[\d+;\d+R|\x1b\[\d+n|\x1b\[\??[\d;]+\$y|\x1b\[[\d;]+t|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\)$/;

/** Whether `data` is xterm's answer to a query of the program's, which the
 * program may wait on, rather than anything the user's keys, clicks or focus
 * sent. A Terminal that takes none of the user's input still passes these
 * on. */
export function isQueryAnswer(data: string): boolean {
  return QUERY_ANSWER.test(data);
}

/** xterm's onKey precedes onData for a browser keyboard event. Programmatic
 * sends and terminal replies only have onData. A paste must match the whole
 * clipboard dispatch. A terminal report (POINTER_REPORT or QUERY_ANSWER)
 * leaves the line as it was. History and unsupported edits invalidate the line until the next
 * keyboard Enter. */
export class TerminalDraft {
  private readonly graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  private draft = new PromptDraft();
  private known = true;
  private cursor = 0;
  private key: string | null = null;
  private pasted: string | null = null;
  private composed: string | null = null;

  keyboard(key: string, trusted: boolean) { this.forgetDispatch(); this.key = trusted ? key : null; }
  clipboard(text: string | null) { this.forgetDispatch(); this.pasted = text; }
  /** Cowork pastes `text` into the terminal itself, as an image's path: the
   * data xterm sends for it goes in as a pasted span, never a typed one, so
   * a typed-only reader, such as a Memory rule's quote, never takes it as
   * the user's words. The caller forgets it once the paste went out. */
  expectPaste(text: string) { this.clipboard(text); }
  composition(text: string | null) { this.forgetDispatch(); this.composed = text; }
  forgetDispatch() { this.key = null; this.pasted = null; this.composed = null; }

  /** Whether `data` is xterm's answer to a query of the program's
   * (isQueryAnswer) and not the key or composition the user just dispatched,
   * which can carry the same bytes: Ctrl+F3 sends a cursor position's shape,
   * CSI 1;5R. */
  queryAnswer(data: string): boolean {
    return this.key !== data && this.composed !== data && isQueryAnswer(data);
  }

  private editCursor(edit: 'backspace' | 'delete' | 'left' | 'right') {
    const { value } = this.draft;
    const backward = edit === 'left' || edit === 'backspace';
    const adjacent = this.graphemes.segment(value).containing(backward ? this.cursor - 1 : this.cursor);
    if (!adjacent) return;
    // Line editors differ on how far one key moves through a compound
    // grapheme. Only update origins when a code point and a grapheme agree.
    if (Array.from(adjacent.segment).length !== 1) {
      this.known = false;
      this.draft.reset();
      return;
    }
    const start = adjacent.index;
    const end = start + adjacent.segment.length;
    if (edit === 'delete' || edit === 'backspace') this.draft.replace(start, end, '', null);
    this.cursor = edit === 'right' ? end : start;
  }

  write(data: string): { prompt: string; spans: WindowSpan[] } | null {
    // A report arrives between a key's dispatch and its data only by chance,
    // so it keeps the pending dispatch as well as the line.
    if (this.key !== data && this.composed !== data && (POINTER_REPORT.test(data) || QUERY_ANSWER.test(data))) return null;
    const keyboard = this.key === data;
    const pasted = this.pasted?.replace(/\r\n|\n/g, '\r') ?? null;
    const composed = this.composed === data;
    this.forgetDispatch();
    if (keyboard && data === '\r') {
      const prompt = this.draft.value;
      const spans = this.known && prompt.length && !/^[!/]/.test(prompt) ? this.draft.spans() : [];
      this.known = true;
      this.cursor = 0;
      this.draft.reset();
      return spans.length ? { prompt, spans } : null;
    }
    if (!this.known) return null;
    if (keyboard && data === '\x7f') {
      this.editCursor('backspace');
    } else if (keyboard && (data === '\x1b[D' || data === '\x1bOD')) {
      this.editCursor('left');
    } else if (keyboard && (data === '\x1b[C' || data === '\x1bOC')) {
      this.editCursor('right');
    } else if (keyboard && data === '\x1b[3~') {
      this.editCursor('delete');
    } else if ((keyboard || composed) && Array.from(data).every(point => point >= ' ' && point !== '\x7f')) {
      this.draft.replace(this.cursor, this.cursor, data, 'typed');
      this.cursor += data.length;
    } else if (pasted !== null && (data === pasted || data === '\x1b[200~' + pasted + '\x1b[201~')) {
      const text = pasted.replace(/\r/g, '\n');
      this.draft.replace(this.cursor, this.cursor, text, 'pasted');
      this.cursor += text.length;
    } else {
      this.known = false;
      this.draft.reset();
    }
    if (this.draft.value.length > 8192) {
      this.draft.reset();
      this.known = false;
    }
    return null;
  }
}


export async function attestTerminalInput(origin: string, sessionId: string, launchSeq: number,
  input: { prompt: string; spans: WindowSpan[] }): Promise<void> {
  const url = origin + '/api/v1/factory/sessions/' + encodeURIComponent(sessionId) + '/submitted-input';
  const signal = AbortSignal.timeout(1500);
  /* Take a turn precondition first. An arm request delayed beyond the
     timeout must never mark the turn after the Enter we release. */
  const before = await fetch(url + '?launch_seq=' + launchSeq, { signal, redirect: 'error', cache: 'no-store' });
  if (!before.ok) return;
  const { conversation, after_turn } = await before.json();
  if (typeof conversation !== 'string' || !Number.isSafeInteger(after_turn)) return;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input.prompt));
  const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error', signal,
    body: JSON.stringify({ launch_seq: launchSeq, conversation, after_turn, sha256,
      length: Array.from(input.prompt).length, spans: input.spans }),
  });
}
