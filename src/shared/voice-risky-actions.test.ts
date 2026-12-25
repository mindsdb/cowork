import { describe, expect, it } from 'vitest';
import {
  ASK_BEFORE_DEFAULTS, askBeforeOf, asksBefore, isActingRole, isMessageBox, isRiskyControl, isTerminal, postsMessage, pressesOnce, riskCategory,
} from './voice-risky-actions';

describe('isRiskyControl', () => {
  it('stops at the controls seen to misfire on a Mac: Zoom\'s Phone tab and a "Send me a copy" checkbox', () => {
    expect(isRiskyControl('AXButton', 'Phone, 4 of 6')).toBe(false);
    expect(isRiskyControl('AXCheckBox', 'Send me a copy')).toBe(false);
    expect(isRiskyControl('checkbox', 'Send me a copy')).toBe(false);
  });
  it('reads page roles as well as AX roles', () => {
    expect(isRiskyControl('button', 'Send')).toBe(true);
    expect(isRiskyControl('link', 'Buy now')).toBe(true);
    expect(isRiskyControl('textbox', 'Send')).toBe(false);
  });
});

describe('isActingRole', () => {
  it.each(['AXButton', 'AXLink', 'AXMenuItem', 'button', 'link', 'menuitem', 'menubutton', 'menubaritem'])('%j acts', (role) => expect(isActingRole(role)).toBe(true));
  it.each(['AXTab', 'AXCheckBox', 'AXRow', 'AXTextField', 'tab', 'checkbox', 'row', 'textfield', ''])('%j selects', (role) => expect(isActingRole(role)).toBe(false));
});

describe('the "Ask before" categories', () => {
  it.each([
    ['Delete', 'delete'], ['Delete account', 'delete'], ['Remove', 'delete'], ['Move to Trash', 'delete'], ['Erase', 'delete'], ['Empty Trash', 'delete'], ['Yes, delete', 'delete'], ['Permanently delete', 'delete'], ['Move to Bin', 'delete'], ['Empty Bin', 'delete'], ['Confirm purchase', 'buy'], ['Confirm your order', 'buy'],
    ['Buy now', 'buy'], ['Place order', 'buy'], ['Order', 'buy'], ['Pay', 'buy'], ['Pay now', 'buy'], ['Check out', 'buy'],
    ['Send', 'send'], ['Post', 'send'], ['Call', 'send'], ['Meet', 'send'], ['Join', 'send'], ['Video call', 'send'], ['Start Meeting', 'send'],
  ])('a button %j is %s', (label, category) => {
    expect(riskCategory('button', label)).toBe(category);
    expect(riskCategory('AXButton', label)).toBe(category);
  });

  it.each(['Contacts', 'Order history', 'Call history', 'Callout', 'Search', 'Video'])('a button %j is none', (label) => {
    expect(riskCategory('button', label)).toBeNull();
  });

  it('by default deleting and sending (posting, replying, calling) ask; buying and paying go ahead', () => {
    expect(ASK_BEFORE_DEFAULTS).toEqual({ delete: true, buy: false, send: true });
    expect(asksBefore('button', 'Delete Note')).toBe('delete');
    for (const label of ['Send', 'Post', 'Call', 'Send reply']) expect(asksBefore('button', label)).toBe('send');
    // The review of #2127: Forward sends; Reply sends what its composer holds, so it asks unless that is empty.
    for (const label of ['Reply', 'Reply all', 'Forward']) expect(asksBefore('button', label), label).toBe('send');
    expect(asksBefore('button', 'Forward', ASK_BEFORE_DEFAULTS, '')).toBe('send');
    for (const label of ['Reply', 'Reply all']) {
      expect(asksBefore('button', label, ASK_BEFORE_DEFAULTS, ''), label).toBeNull();
      expect(asksBefore('button', label, ASK_BEFORE_DEFAULTS, 'see you at 3'), label).toBe('send');
    }
    for (const label of ['Buy now', 'Pay']) expect(asksBefore('button', label)).toBeNull();
    // A bare Forward in a browser is the page's history, unless a message or a share dialog is in view.
    expect(asksBefore('button', 'Forward', ASK_BEFORE_DEFAULTS, undefined, { browser: true })).toBeNull();
    expect(asksBefore('button', 'Go forward', ASK_BEFORE_DEFAULTS, undefined, { browser: true, message: false })).toBeNull();
    expect(asksBefore('button', 'Forward', ASK_BEFORE_DEFAULTS, undefined, { browser: true, message: true })).toBe('send');
    expect(asksBefore('button', 'Forward', ASK_BEFORE_DEFAULTS, undefined, { browser: false })).toBe('send');
    expect(asksBefore('button', 'Forward message', ASK_BEFORE_DEFAULTS, undefined, { browser: true })).toBe('send');
  });

  it('each switch makes its own category ask, and only it', () => {
    expect(asksBefore('button', 'Buy now', { delete: true, buy: true, send: false })).toBe('buy');
    expect(asksBefore('button', 'Send', { delete: true, buy: true, send: false })).toBeNull();
    expect(asksBefore('button', 'Send', { delete: false, buy: false, send: true })).toBe('send');
    expect(asksBefore('button', 'Call', { delete: false, buy: false, send: true })).toBe('send');
  });

  it('with "Deleting something" off (and the others off), nothing ever asks', () => {
    const off = { delete: false, buy: false, send: false };
    for (const label of ['Delete', 'Move to Trash', 'Send', 'Buy now', 'Call']) expect(asksBefore('button', label, off)).toBeNull();
    // A dry run still stops before them all.
    expect(isRiskyControl('button', 'Send')).toBe(true);
  });

  it('reads saved switches, each a boolean, else its default', () => {
    expect(askBeforeOf(undefined)).toEqual(ASK_BEFORE_DEFAULTS);
    expect(askBeforeOf({ delete: false, buy: 'yes', send: true, extra: true })).toEqual({ delete: false, buy: false, send: true });
  });

  it('a key that posts a message: Return in a chat app\'s box, cmd+Return in a mail app\'s; never shift+Return or another app', () => {
    expect(isMessageBox('Slack', 'textarea', 'Message #general')).toBe(true);
    expect(isMessageBox('Slack', 'searchfield', 'Search')).toBe(false);
    expect(isMessageBox('Mail', 'textarea', 'Message Body')).toBe(true);
    expect(isMessageBox('TextEdit', 'textarea', 'Message')).toBe(false);
    expect(postsMessage('Slack', 'return')).toBe(true);
    expect(postsMessage('Slack', ['cmd', 'return'])).toBe(true);
    expect(postsMessage('Slack', 'shift+return')).toBe(false);
    expect(postsMessage('Mail', 'return')).toBe(false);
    expect(postsMessage('Mail', 'cmd+return')).toBe(true);
    expect(postsMessage('Notes', 'return')).toBe(false);
    // A terminal (the owner's 05:33 call): Return runs what is at its prompt, or sends it to the program there.
    for (const app of ['Terminal', 'iTerm2', 'Warp', 'Ghostty', 'Windows Terminal']) expect(postsMessage(app, 'return'), app).toBe(true);
    expect(postsMessage('Terminal', 'shift+return')).toBe(false);
    expect(postsMessage('Terminal', 'cmd+return')).toBe(false);
    expect(isTerminal('Terminal')).toBe(true);
    expect(isTerminal('Code', 'Terminal 1, zsh')).toBe(true);
    expect(isTerminal('Code', 'editor.ts')).toBe(false);
    expect(isTerminal('Notes')).toBe(false);
    // Web mail in a browser, by its window's title.
    expect(postsMessage('Google Chrome', 'cmd+return', 'Inbox (3) – dana@example.com – Gmail')).toBe(true);
    expect(postsMessage('Google Chrome', 'return', 'Inbox (3) – dana@example.com – Gmail')).toBe(false);
    expect(postsMessage('Google Chrome', 'cmd+return', 'Q3 plan – Google Docs')).toBe(false);
    expect(postsMessage('Google Chrome', 'cmd+return')).toBe(false);
    expect(isMessageBox('Google Chrome', 'textarea', 'Message Body', 'Inbox – dana@example.com – Gmail')).toBe(true);
    expect(isMessageBox('Google Chrome', 'textfield', 'Subject', 'Inbox – dana@example.com – Gmail')).toBe(false);
    expect(isMessageBox('Google Chrome', 'textarea', 'Message Body', 'Q3 plan – Google Docs')).toBe(false);
  });
});

describe('pressesOnce (the review of #2127)', () => {
  it('toggles and verbs with consequences, never a plain row or link', () => {
    for (const [role, label, value] of [['button', 'Star'], ['button', 'Unstar'], ['button', 'Like'], ['button', 'Mute'], ['button', 'Mark as read'], ['button', 'Mark unread'], ['button', 'Follow'], ['checkbox', 'Done'], ['AXSwitch', 'Wi-Fi'], ['button', 'Bold', '1'],
      ['button', 'Approve'], ['button', 'Merge pull request'], ['button', 'Squash and merge'], ['button', 'Run'], ['button', 'Accept'], ['button', 'Archive'], ['button', 'Confirm'], ['button', 'Submit']] as [string, string, string?][]) {
      expect(pressesOnce(role, label, value), label).toBe(true);
    }
    for (const [role, label] of [['row', 'acme-stats'], ['link', 'Pricing'], ['button', 'Manage my sidebar'], ['button', 'Runbook settings'], ['tab', 'Inbox']]) {
      expect(pressesOnce(role, label), label).toBe(false);
    }
  });
});

describe('Commit and Merge (the review of #2127)', () => {
  it('ask like a send; merging cells or a commit history does not', () => {
    for (const label of ['Commit', 'Commit changes', 'Commit and push', 'Commit to main', 'Merge', 'Merge pull request', 'Squash and merge', 'Rebase and merge', 'Confirm merge']) expect(riskCategory('button', label), label).toBe('send');
    for (const label of ['Merge cells', 'Commit history', 'Commit message', 'Merge conflicts']) expect(riskCategory('button', label), label).toBeNull();
  });
});
