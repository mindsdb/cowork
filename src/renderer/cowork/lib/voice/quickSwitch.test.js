import { describe, expect, it } from 'vitest';
import { arrived, jumpFor, stillOpen, switcherField, switcherKey } from './quickSwitch';

describe('the quick switcher jump', () => {
  it("knows the apps' switcher keys", () => {
    expect(switcherKey('Slack')).toBe('cmd+k');
    expect(switcherKey('Discord')).toBe('cmd+k');
    expect(switcherKey('Code')).toBe('cmd+p');
    expect(switcherKey('Notes')).toBe('');
  });

  it('jumps for "go to <place>" with the place as an input; going there is all, unless more follows', () => {
    const objective = (text, inputs = { channel: 'Daily Stats' }) => ({ text, inputs });
    expect(jumpFor({ app: 'Slack', objective: objective('Open the channel named in channel') }))
      .toEqual({ key: 'cmd+k', input: 'channel', value: 'Daily Stats', only: true });
    expect(jumpFor({ app: 'Slack', objective: objective('Go to the channel and read the latest messages') })).toMatchObject({ only: false });
    expect(jumpFor({ app: 'Code', objective: objective('switch to the file', { file: 'app.ts' }) })).toMatchObject({ key: 'cmd+p', input: 'file' });
    // No place to type, another app, or not a go-to: no jump.
    expect(jumpFor({ app: 'Slack', objective: objective('Open the channel', {}) })).toBeNull();
    expect(jumpFor({ app: 'Notes', objective: objective('Open the note') })).toBeNull();
    // A message's text is never typed into the switcher, even as the only input.
    expect(jumpFor({ app: 'Slack', objective: objective('Open #general and post the text in message', { message: 'Hello all' }) })).toBeNull();
    expect(jumpFor({ app: 'Slack', objective: objective('Read my unread messages') })).toBeNull();
  });

  it("finds the switcher's field: the focused one first", () => {
    expect(switcherField([{ n: 1, role: 'button' }, { n: 2, role: 'combobox' }, { n: 3, role: 'textarea', focused: true }])?.n).toBe(3);
    expect(switcherField([{ n: 1, role: 'button' }, { n: 2, role: 'combobox' }])?.n).toBe(2);
    expect(switcherField([{ n: 1, role: 'textfield', secure: true }])).toBeNull();
    // The switcher didn't open: the message box was there before, so nothing is typed into it.
    const composer = { n: 9, role: 'textarea', name: 'Message to general', path: 'composer' };
    expect(switcherField([composer], [composer])).toBeNull();
    expect(switcherField([composer, { n: 10, role: 'combobox', name: 'Search' }], [composer])?.n).toBe(10);
  });

  it("knows it arrived from the title, or from something new that names the place once the switcher has closed", () => {
    const field = { role: 'combobox', name: 'Search', path: 'switcher' };
    const row = { role: 'row', name: 'acme_daily_stats', path: 'Home > Channels' };
    const before = [row, { role: 'textarea', name: 'Message to inbound-inquiries', path: 'composer' }];
    expect(arrived({ title: '* acme_daily_stats', value: 'Daily Stats' })).toBe(true);
    // The message box now names it, the switcher gone.
    expect(arrived({ title: 'Home', items: [row, { role: 'textarea', name: 'Message to acme_daily_stats', path: 'composer' }], before, field, value: 'Daily Stats' })).toBe(true);
    // Only the sidebar row that was always there names it: not there.
    expect(arrived({ title: 'Home', items: before, before, field, value: 'Daily Stats' })).toBe(false);
    // The switcher still open, its list naming it: not there yet.
    expect(arrived({ title: 'Home', items: [field, { role: 'statictext', name: 'acme_daily_stats', path: 'switcher' }], before, field, value: 'Daily Stats' })).toBe(false);
    expect(arrived({ title: 'anything', value: '' })).toBe(false);
    // A name already in the title before the jump (the workspace's) proves nothing.
    expect(arrived({ title: 'Stats Team - Slack', titleBefore: 'Stats Team - Slack', items: before, before, field, value: 'Stats' })).toBe(false);
  });

  it('Return only while the switcher is still open', () => {
    const field = { role: 'combobox', name: 'Search', path: 'switcher' };
    expect(stillOpen([field], field)).toBe(true);
    expect(stillOpen([{ role: 'textarea', name: 'Message to general' }], field)).toBe(false);
    expect(stillOpen([field], null)).toBe(false);
  });
});

describe('the switcher without "go to" (blind M-07)', () => {
  it.each([
    ['Slack', "what's new in the daily stats channel", { channel: 'daily stats' }, { key: 'cmd+k', input: 'channel', value: 'daily stats', only: false }],
    ['Slack', 'check #daily-stats', { channel: 'daily-stats' }, { key: 'cmd+k', input: 'channel', value: 'daily-stats', only: false }],
    ['Microsoft Teams', 'go to Design', { channel: 'Design' }, { key: 'cmd+g', input: 'channel', value: 'Design', only: true }],
    ['Slack', 'post hello', { message: 'hello' }, null],
    ['Slack', 'summarize the week', { channel: 'daily stats' }, null],
    ['Notes', "what's in the daily stats channel", { channel: 'daily stats' }, null],
  ])('%s: "%s"', (app, text, inputs, want) => {
    expect(jumpFor({ app, objective: { text, inputs } })).toEqual(want);
  });
});
