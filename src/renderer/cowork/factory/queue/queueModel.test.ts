import { describe, expect, it } from 'vitest';
import { TRAY_HOLD_REASONS, type TraySendRowNote } from '../../../../shared/factory-contract';
import { SEND_NOW_HELD_CAUSES } from '../../../../shared/factory-send-queue';
import type { InputHoldCause, SendNowOff } from '../../../../shared/factory-tray';
import { SUPPORTED_LOCALES } from '../../../../shared/i18n/locales';
import en from '../../../../shared/i18n/locales/en/factory.json';
import { WATCH_CAUSES } from '../inbox/inboxModel';
import {
  dialogHolds, FAILURE_LINES, INPUT_NOT_CLEAR_HELD_LINE, INPUT_NOT_CLEAR_SEND_NOW_LINE, isHoldReason, queueActions, queuedWords, REASON_LINES,
  reasonLine, REFUSAL_LINES, RETURN_LINES, SCREEN_LINES, SEND_NOW_OFF_DIALOG_CAUSE_LINE, SEND_NOW_OFF_LINES, sendNowOffLine,
} from './queueModel';

/* Every cause of the key counter's holds, which the type keeps complete. */
const CAUSES = Object.keys({
  paste_open: true, dialog: true, menu: true, vim_keys: true, cowork_words: true, command: true, recalled: true, edit: true, esc: true,
  interrupt: true, taken_back: true, stash: true, overflow: true, paused: true,
} satisfies Record<InputHoldCause, true>) as InputHoldCause[];
/* The causes Send now types over once the screen reads clear. */
const OVER_KEYS_CAUSES = CAUSES.filter(cause => !(SEND_NOW_HELD_CAUSES as readonly InputHoldCause[]).includes(cause));
/* Each thing a check read that keeps Send now off, which the type keeps
   complete. */
const SEND_NOW_OFF = Object.keys({ box_text: true, writer_busy: true, recent_key: true } satisfies Record<SendNowOff, true>) as SendNowOff[];

describe('what a queued item offers', () => {
  it.each([
    ['needs_you', { sendNow: 'off', sendAnyway: false, copy: false }],
    ['no_input_state', { sendNow: 'on', sendAnyway: false, copy: false }],
    ['stopped', { sendNow: 'off', sendAnyway: false, copy: false }],
    ['writer_paused', { sendNow: 'off', sendAnyway: false, copy: false }],
    ['writer_working', { sendNow: 'off', sendAnyway: false, copy: false }],
    ['unsent_text', { sendNow: null, sendAnyway: true, copy: true }],
    ['input_not_clear', { sendNow: 'off', sendAnyway: false, copy: true }],
  ] as const)('offers %s its row of the table', (reason, actions) => {
    expect(queueActions(reason, null, null, null)).toEqual(actions);
  });

  it('offers an item with no reason only Edit and Remove', () => {
    expect(queueActions(null, null, null, null)).toEqual({ sendNow: null, sendAnyway: false, copy: false });
  });

  /* Desktop main types such an item once the tab's screen reads the box
     clear while the writer is idle, and no key came in the tab for
     KEY_ECHO_MS before its mark. */
  it.each(OVER_KEYS_CAUSES)('offers Send now on an input_not_clear item the key counter held for %s with no screen blocker', cause => {
    expect(queueActions('input_not_clear', null, cause, null)).toEqual({ sendNow: 'on', sendAnyway: false, copy: true });
  });

  /* A click there could type over the box's text, wait on the writer's
     turn with no answer, or read a key the screen may not show yet. */
  it.each(SEND_NOW_OFF)('keeps Send now off on an input_not_clear item whose latest check read %s, whatever the cause', off => {
    for (const cause of OVER_KEYS_CAUSES) {
      expect(queueActions('input_not_clear', null, cause, off), cause).toEqual({ sendNow: 'off', sendAnyway: false, copy: true });
    }
  });

  /* An overflowed log dropped keys that may have left anything in the box,
     so only a confirmed submit clears it. Copy as Markdown stays. */
  it('keeps Send now off on an input_not_clear item held for a paste, a dialog, a command, vim’s keys or an overflow, or with no cause', () => {
    expect([...SEND_NOW_HELD_CAUSES].sort()).toEqual(['command', 'dialog', 'overflow', 'paste_open', 'vim_keys']);
    for (const cause of [...SEND_NOW_HELD_CAUSES, null]) {
      expect(queueActions('input_not_clear', null, cause, null), String(cause)).toEqual({ sendNow: 'off', sendAnyway: false, copy: true });
    }
  });

  it('keeps Send now off on an input_not_clear item a screen blocker holds too, whatever the cause', () => {
    for (const screen of Object.keys(SCREEN_LINES) as (keyof typeof SCREEN_LINES)[]) {
      expect(queueActions('input_not_clear', screen, 'recalled', null), screen).toEqual({ sendNow: 'off', sendAnyway: false, copy: true });
    }
  });

  it('reads a cause only on an input_not_clear item', () => {
    for (const reason of TRAY_HOLD_REASONS.filter(candidate => candidate !== 'input_not_clear')) {
      expect(queueActions(reason, null, 'recalled', null), reason).toEqual(queueActions(reason, null, null, null));
    }
  });

  /* The key counter's `dialog` cause where the screen check saw no dialog
     says why in its own line (sendNowOffLine). */
  it('says a dialog holds Send now for the user’s answer and a dialog the screen check saw, and for nothing else', () => {
    expect(dialogHolds('needs_you', null)).toBe(true);
    expect(dialogHolds('input_not_clear', 'dialog')).toBe(true);
    expect(dialogHolds('input_not_clear', null)).toBe(false);
    expect(dialogHolds('input_not_clear', 'menu')).toBe(false);
    expect(dialogHolds('no_input_state', null)).toBe(false);
    expect(dialogHolds('stopped', null)).toBe(false);
    expect(dialogHolds(null, null)).toBe(false);
  });

  it('reads every hold reason as one, and no other reason', () => {
    for (const reason of TRAY_HOLD_REASONS) expect(isHoldReason(reason)).toBe(true);
    expect(isHoldReason('tab_gone')).toBe(false);
    expect(isHoldReason(null)).toBe(false);
  });
});

describe('the queue’s words', () => {
  /* Each key names a string in the English catalog, which check:i18n keeps
     the other catalogs in step with. */
  function lookUp(key: string): unknown {
    return key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], en);
  }

  it.each([
    ['reason', REASON_LINES], ['refusal', REFUSAL_LINES], ['failure', FAILURE_LINES], ['return', RETURN_LINES],
    ['screen blocker with a line', SCREEN_LINES],
  ] as const)('names a string for each %s', (_kind, lines) => {
    for (const key of Object.values(lines)) if (key !== null) expect(typeof lookUp(key), key).toBe('string');
  });

  /* A blocker that lasts until the agent restarts, or that waits on a step
     in the tab, names it; one that clears on its own keeps the line that
     says it types once the input clears. */
  it.each([
    ['no_mirror', 'sendQueue.screen.no_mirror'],
    ['mirror_dropped', 'sendQueue.screen.mirror_dropped'],
    ['host_gone', 'sendQueue.screen.host_gone'],
    ['insert_unseen', 'sendQueue.screen.insert_unseen'],
    ['mode', 'sendQueue.screen.mode'],
    ['unrecognized', 'sendQueue.screen.unrecognized'],
    ['dialog', 'sendQueue.screen.dialog'],
    ['menu', REASON_LINES.input_not_clear],
    ['esc_hint', REASON_LINES.input_not_clear],
    ['prompt_hooks', REASON_LINES.input_not_clear],
    ['unread', REASON_LINES.input_not_clear],
    [null, REASON_LINES.input_not_clear],
  ] as const)('reads an input_not_clear item the screen check held for %s with its line', (screen, key) => {
    expect(reasonLine('input_not_clear', null, screen)).toBe(key);
  });

  /* The sidecar answers needs_you only while the box doesn't read clear, so
     what the screen shows over the box, such as the agent's own permission
     dialog, says why the item waits. */
  it('reads a needs_you item with the line of what the screen shows over the box, or its own', () => {
    expect(reasonLine('needs_you', null, 'dialog')).toBe('sendQueue.screen.dialog');
    expect(reasonLine('needs_you', null, 'no_mirror')).toBe(SCREEN_LINES.no_mirror);
    expect(reasonLine('needs_you', null, 'menu')).toBe(REASON_LINES.needs_you);
    expect(reasonLine('needs_you', null, null)).toBe(REASON_LINES.needs_you);
  });

  /* The generic line stays for a Codex tab's hold, which carries no cause,
     and for a blocker with no line of its own over a cause the screen may
     answer for. */
  it('names Send now in the line of an input_not_clear item whose hold the screen may answer for, and in no other', () => {
    expect(typeof lookUp(INPUT_NOT_CLEAR_SEND_NOW_LINE)).toBe('string');
    for (const cause of OVER_KEYS_CAUSES) expect(reasonLine('input_not_clear', null, null, cause), cause).toBe(INPUT_NOT_CLEAR_SEND_NOW_LINE);
    for (const cause of SEND_NOW_HELD_CAUSES) expect(reasonLine('input_not_clear', null, null, cause), cause).toBe(INPUT_NOT_CLEAR_HELD_LINE);
    expect(reasonLine('input_not_clear', null, null, null)).toBe(REASON_LINES.input_not_clear);
    expect(reasonLine('input_not_clear', null, 'menu', 'recalled')).toBe(REASON_LINES.input_not_clear);
    expect(reasonLine('input_not_clear', null, 'no_mirror', 'recalled')).toBe(SCREEN_LINES.no_mirror);
  });

  /* An empty box doesn't release an item held for a cause Send now never
     types over, so its line says it waits until Cowork can follow the
     input again. A screen blocker with a line of its own names what the
     screen shows first; one with no line leaves the held line. */
  it('gives an input_not_clear item held for a paste, a dialog, a command, vim’s keys or an overflow the held line', () => {
    expect(typeof lookUp(INPUT_NOT_CLEAR_HELD_LINE)).toBe('string');
    for (const cause of SEND_NOW_HELD_CAUSES) {
      expect(reasonLine('input_not_clear', null, null, cause), cause).toBe(INPUT_NOT_CLEAR_HELD_LINE);
      for (const screen of Object.keys(SCREEN_LINES) as (keyof typeof SCREEN_LINES)[]) {
        expect(reasonLine('input_not_clear', null, screen, cause), `${cause} ${screen}`).toBe(SCREEN_LINES[screen] ?? INPUT_NOT_CLEAR_HELD_LINE);
      }
    }
    for (const reason of TRAY_HOLD_REASONS.filter(candidate => candidate !== 'input_not_clear')) {
      expect(reasonLine(reason, null, null, 'dialog'), reason).toBe(REASON_LINES[reason]);
    }
  });

  /* The item's line names Send now whatever its latest check read, and the
     off line under it says what keeps it off for now. */
  it.each(SEND_NOW_OFF)('gives an item whose latest check read %s the Send now line and its own off line', off => {
    expect(typeof lookUp(SEND_NOW_OFF_LINES[off]), off).toBe('string');
    for (const cause of OVER_KEYS_CAUSES) {
      expect(reasonLine('input_not_clear', null, null, cause), cause).toBe(INPUT_NOT_CLEAR_SEND_NOW_LINE);
      expect(sendNowOffLine('input_not_clear', null, cause, off), cause).toBe(SEND_NOW_OFF_LINES[off]);
    }
  });

  /* A held cause, a Codex tab's hold or a screen blocker keeps Send now off
     with the reason's own line, so no off line says what a check read. The
     dialog line stays only while the writer waits on the user's answer or
     the screen shows a dialog; the key counter's `dialog` cause with no
     dialog on the screen, from a dialog the writer's hooks opened or a key
     the counter couldn't follow inside one, gets its own off line. */
  it('gives an off line only where the screen may answer for the hold, a dialog shows, or the key counter holds for a dialog', () => {
    for (const off of [...SEND_NOW_OFF, null]) {
      for (const cause of [...SEND_NOW_HELD_CAUSES.filter(held => held !== 'dialog'), null]) {
        expect(sendNowOffLine('input_not_clear', null, cause, off), `${String(cause)} ${String(off)}`).toBeNull();
      }
      expect(sendNowOffLine('input_not_clear', 'menu', 'recalled', off)).toBeNull();
      expect(sendNowOffLine('no_input_state', null, null, off)).toBeNull();
      expect(sendNowOffLine('no_input_state', null, 'dialog', off)).toBeNull();
      expect(sendNowOffLine('needs_you', null, null, off)).toBe('sendQueue.sendNowOff');
      expect(sendNowOffLine('needs_you', null, 'dialog', off)).toBe('sendQueue.sendNowOff');
      expect(sendNowOffLine('input_not_clear', 'dialog', 'recalled', off)).toBe('sendQueue.sendNowOff');
      expect(sendNowOffLine('input_not_clear', 'dialog', 'dialog', off)).toBe('sendQueue.sendNowOff');
      expect(sendNowOffLine('input_not_clear', null, 'dialog', off)).toBe(SEND_NOW_OFF_DIALOG_CAUSE_LINE);
      expect(sendNowOffLine('input_not_clear', 'menu', 'dialog', off)).toBe(SEND_NOW_OFF_DIALOG_CAUSE_LINE);
    }
    for (const cause of OVER_KEYS_CAUSES) expect(sendNowOffLine('input_not_clear', null, cause, null), cause).toBeNull();
  });

  /* Each off line names the agent in the locale's own words, and the one
     for a recent key takes KEY_ECHO_MS in seconds, which the window passes,
     rather than a number of its own. */
  it.each(SUPPORTED_LOCALES)('names the agent in each Send now off line in %s', async locale => {
    const catalog = (await import(`../../../../shared/i18n/locales/${locale}/factory.json`)).default as typeof en;
    for (const off of SEND_NOW_OFF) {
      const words = catalog.sendQueue.sendNowOffReasons[off];
      expect(words, off).toContain('{agent}');
      expect(words, off).not.toContain('—');
    }
    expect(catalog.sendQueue.sendNowOffReasons.recent_key).toContain('{seconds}');
    expect(catalog.sendQueue.sendNowOffReasons.recent_key).not.toMatch(/\p{Nd}/u);
  });

  /* The off line for the key counter's `dialog` cause, and the held line,
     name the agent and the buttons they speak of in the locale's own
     words. */
  it.each(SUPPORTED_LOCALES)('names the agent, Send now and Copy as Markdown in the dialog cause and held lines in %s', async locale => {
    const catalog = (await import(`../../../../shared/i18n/locales/${locale}/factory.json`)).default as typeof en;
    const dialogCause = catalog.sendQueue.sendNowOffDialogCause;
    expect(dialogCause).toContain('{agent}');
    expect(dialogCause).toContain(catalog.sendQueue.actions.sendNow);
    expect(dialogCause).not.toContain('—');
    const held = catalog.sendQueue.reasons.input_not_clear_held;
    expect(held).toContain('{agent}');
    expect(held).toContain(catalog.sendQueue.actions.copyMarkdown);
    expect(held).not.toContain('—');
    expect(typeof lookUp(SEND_NOW_OFF_DIALOG_CAUSE_LINE)).toBe('string');
  });

  /* The line names the agent and the two buttons it offers in the locale's
     own words. */
  it.each(SUPPORTED_LOCALES)('names the agent, Send now and Copy as Markdown in the Send now line in %s', async locale => {
    const catalog = (await import(`../../../../shared/i18n/locales/${locale}/factory.json`)).default as typeof en;
    const words = catalog.sendQueue.reasons.input_not_clear_send_now;
    expect(words).toContain('{agent}');
    expect(words).toContain(catalog.sendQueue.actions.sendNow);
    expect(words).toContain(catalog.sendQueue.actions.copyMarkdown);
    expect(words).not.toContain('—');
  });

  it('keeps every other reason’s line whatever the screen check saw', () => {
    for (const reason of TRAY_HOLD_REASONS.filter(candidate => candidate !== 'input_not_clear' && candidate !== 'needs_you')) {
      expect(reasonLine(reason, null, 'no_mirror')).toBe(REASON_LINES[reason]);
    }
  });

  it.each(SUPPORTED_LOCALES)('names the agent in each screen line in %s', async locale => {
    const catalog = (await import(`../../../../shared/i18n/locales/${locale}/factory.json`)).default as typeof en;
    for (const words of Object.values(catalog.sendQueue.screen)) expect(words).toContain('{agent}');
  });

  it('says the same line for words that came back and a send that failed after Cowork’s first key', () => {
    const line = 'Not sent: {agent} was stopped while Cowork typed, and some of these words may be in its input. There, press Ctrl+U until it’s empty, then send this again.';
    expect(lookUp(RETURN_LINES.not_delivered)).toBe(line);
    expect(lookUp(FAILURE_LINES.not_delivered)).toBe(line);
  });

  it('names why a no_input_state item waits below full watch, and keeps every other reason’s line', () => {
    expect(reasonLine('no_input_state', null)).toBe(REASON_LINES.no_input_state);
    expect(reasonLine('no_input_state', 'sidecar_restarted')).toBe('sendQueue.watch.restarted');
    for (const cause of WATCH_CAUSES.filter(candidate => candidate !== 'sidecar_restarted')) {
      expect(reasonLine('no_input_state', cause)).toBe('sendQueue.watch.hooks');
    }
    for (const reason of TRAY_HOLD_REASONS.filter(candidate => candidate !== 'no_input_state')) {
      expect(reasonLine(reason, 'sidecar_restarted')).toBe(REASON_LINES[reason]);
      expect(reasonLine(reason, 'no_hooks')).toBe(REASON_LINES[reason]);
    }
    for (const key of ['sendQueue.watch.restarted', 'sendQueue.watch.hooks']) expect(typeof lookUp(key), key).toBe('string');
  });

  /* Each watch line puts the agent's name and the Agents row's cause words
     into the locale's own frame. */
  it.each(SUPPORTED_LOCALES)('names the agent and the cause in each watch line in %s', async locale => {
    const catalog = (await import(`../../../../shared/i18n/locales/${locale}/factory.json`)).default as typeof en;
    for (const words of Object.values(catalog.sendQueue.watch)) {
      expect(words).toContain('{agent}');
      expect(words).toContain('{cause}');
    }
    expect(catalog.sendQueue.watch.hooks).toContain(catalog.sendQueue.actions.sendNow);
  });

  /* The refusal names one command and then refers to it, as English
     does, so its pronoun agrees. */
  it.each([
    ['de', 'Cowork gibt keinen Befehl ein. Geben Sie ihn im Terminal von {agent} ein.'],
    ['es', 'Cowork no escribe un comando. Escríbelo en el Terminal de {agent}.'],
    ['it', 'Cowork non digita un comando. Digitalo nel Terminale di {agent}.'],
    ['pt-BR', 'O Cowork não digita um comando. Digite-o no Terminal de {agent}.'],
  ] as const)('says the command refusal in the singular in %s', async (locale, words) => {
    const catalog = (await import(`../../../../shared/i18n/locales/${locale}/factory.json`)).default as typeof en;
    expect(catalog.sendQueue.refusals.command).toBe(words);
  });

  it('says the dialog line for a dialog_open refusal', () => {
    expect(lookUp(REFUSAL_LINES.dialog_open)).toBe('Send now stays off while a permission or trust dialog is open.');
  });
});

function rowNote(id: string, note: string | null, quote = 'runs passed', endQuote: string | null = null): TraySendRowNote {
  return {
    note_id: id, anchor: { page_id: 'pg', version: 3, block_line: 3, quote, end_quote: endQuote, prefix: '', suffix: '' }, note, line: 3,
  };
}

describe('what a queued tray send quotes', () => {
  it('quotes the words of each note that has some, in the send’s order, trimmed', () => {
    expect(queuedWords([rowNote('n1', 'Is this only on staging?'), rowNote('n2', null), rowNote('n3', '\n and on CI too \n')]))
      .toEqual(['Is this only on staging?', 'and on CI too']);
  });

  it('quotes each passage of a send of highlights alone, a long selection by its start and end', () => {
    expect(queuedWords([rowNote('n1', null), rowNote('n2', '   ', 'Part b', 'done')])).toEqual(['runs passed', 'Part b…done']);
  });

  it('quotes nothing for a send whose notes didn’t read', () => {
    expect(queuedWords([])).toEqual([]);
  });
});
