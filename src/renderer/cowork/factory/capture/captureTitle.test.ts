import { describe, expect, it } from 'vitest';
import { parseCaptureTitle } from './captureTitle';

const projects = [
  { id: 'p-general', name: 'general' },
  { id: 'p-web', name: 'Web App' },
];
const today = new Date(2026, 11, 14, 23, 30);

describe('parseCaptureTitle', () => {
  it('sets the due date to the local day after today for "tomorrow" and takes the word out', () => {
    expect(parseCaptureTitle('Rotate the staging deploy key tomorrow', { projects, today })).toEqual({
      title: 'Rotate the staging deploy key', due: '2026-12-15', projectId: null, ticketRefs: [], read: [{ start: 30, end: 38 }],
    });
  });

  it('reads "tomorrow" in any case as a whole word, with punctuation after it, and nowhere inside a word', () => {
    expect(parseCaptureTitle('TOMORROW: run the login test 50 times', { projects, today }))
      .toMatchObject({ title: 'run the login test 50 times', due: '2026-12-15' });
    expect(parseCaptureTitle("Scope tomorrow's review and the tomorrowland deck", { projects, today }))
      .toMatchObject({ title: "Scope tomorrow's review and the tomorrowland deck", due: null });
  });

  it.each([
    ['the end of a month', new Date(2026, 10, 30, 9), '2026-12-01'],
    ['the end of a year', new Date(2026, 11, 31, 23, 59), '2027-01-01'],
    ['a leap day', new Date(2028, 1, 28, 12), '2028-02-29'],
  ])('rolls tomorrow over %s', (_, day, due) => {
    expect(parseCaptureTitle('Ship it tomorrow', { projects, today: day }).due).toBe(due);
  });

  it('picks the project a #tag names, in any case, with hyphens for spaces, and takes the tag out', () => {
    expect(parseCaptureTitle('Fix the export #General', { projects, today }))
      .toEqual({ title: 'Fix the export', due: null, projectId: 'p-general', ticketRefs: [], read: [{ start: 15, end: 23 }] });
    expect(parseCaptureTitle('Check the #web-app login page', { projects, today }))
      .toMatchObject({ title: 'Check the login page', projectId: 'p-web' });
  });

  it('keeps a #tag that names no project in the title', () => {
    expect(parseCaptureTitle('Retry the #flaky test', { projects, today }))
      .toEqual({ title: 'Retry the #flaky test', due: null, projectId: null, ticketRefs: [], read: [] });
  });

  it('takes up to three ticket numbers in order and keeps them in the title', () => {
    expect(parseCaptureTitle('Answer NW-128 and NW-129 (ENG-7) tomorrow #general', { projects, today })).toEqual({
      title: 'Answer NW-128 and NW-129 (ENG-7)', due: '2026-12-15', projectId: 'p-general', ticketRefs: ['NW-128', 'NW-129', 'ENG-7'],
      read: [{ start: 33, end: 41 }, { start: 42, end: 50 }],
    });
    expect(parseCaptureTitle('Read (NW-128) first', { projects, today }).ticketRefs).toEqual(['NW-128']);
    expect(parseCaptureTitle('Not a ticket: nw-128 or NW-0', { projects, today }).ticketRefs).toEqual([]);
    expect(parseCaptureTitle('A-1 B-2 C-3 D-4', { projects, today }).ticketRefs).toEqual(['A-1', 'B-2', 'C-3']);
  });

  it('keeps a ticket number that comes after look-alikes such as UTF-8, so the sidecar can still link it', () => {
    expect(parseCaptureTitle('Fix the UTF-8 decoding for NW-128', { projects, today }).ticketRefs).toEqual(['UTF-8', 'NW-128']);
    expect(parseCaptureTitle('Hash with SHA-256 per ISO-8601 on NW-128', { projects, today }).ticketRefs)
      .toEqual(['SHA-256', 'ISO-8601', 'NW-128']);
  });

  it('names where each word it took out sits in the text, its punctuation and the spaces around it kept', () => {
    const text = '  Rotate   the key \t tomorrow,  #web-app now ';
    const { read } = parseCaptureTitle(text, { projects, today });
    expect(read.map(({ start, end }) => text.slice(start, end))).toEqual(['tomorrow,', '#web-app']);
    expect(parseCaptureTitle('Retry the #flaky test on NW-128', { projects, today }).read).toEqual([]);
  });

  it('collapses extra whitespace', () => {
    expect(parseCaptureTitle('  Rotate   the key \t tomorrow  now ', { projects, today }).title).toBe('Rotate the key now');
  });
});
