import { describe, expect, it } from 'vitest';
import { TRAY_HOLD_REASONS, type TraySendRowNote } from '../../../../shared/factory-contract';
import { SUPPORTED_LOCALES } from '../../../../shared/i18n/locales';
import en from '../../../../shared/i18n/locales/en/factory.json';
import { WATCH_CAUSES } from '../inbox/inboxModel';
import {
  dialogHolds, FAILURE_LINES, isHoldReason, queueActions, queuedWords, REASON_LINES, reasonLine, REFUSAL_LINES, RETURN_LINES, SCREEN_LINES,
} from './queueModel';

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
    expect(queueActions(reason)).toEqual(actions);
  });

  it('offers an item with no reason only Edit and Remove', () => {
    expect(queueActions(null)).toEqual({ sendNow: null, sendAnyway: false, copy: false });
  });

  it('says why Send now is off for the user’s answer or a dialog the screen check saw, and for nothing else', () => {
    expect(dialogHolds('needs_you', undefined)).toBe(true);
    expect(dialogHolds('input_not_clear', 'dialog')).toBe(true);
    expect(dialogHolds('input_not_clear', 'menu')).toBe(false);
    expect(dialogHolds('stopped', undefined)).toBe(false);
    expect(dialogHolds(null, undefined)).toBe(false);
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

  it('keeps every other reason’s line whatever the screen check saw', () => {
    for (const reason of TRAY_HOLD_REASONS.filter(candidate => candidate !== 'input_not_clear')) {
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
