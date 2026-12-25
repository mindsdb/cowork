// The grammar's eval is X1's resolver:grammar rows (tests/voice-computer); these are its unit checks.
import { describe, expect, it } from 'vitest';
import { fastCommand } from './voice-grammar';

describe('fastCommand', () => {
  it('turns a short command into one action', () => {
    expect(fastCommand('Okay, minimize this.')).toEqual({ kind: 'window.minimize' });
    expect(fastCommand('maximize Terminal please')).toEqual({ kind: 'window.maximize', target: { app: 'Terminal' } });
    expect(fastCommand('restore the TextEdit window')).toEqual({ kind: 'window.restore', target: { app: 'the TextEdit' } });
    expect(fastCommand('tile Notes to the left half')).toEqual({ kind: 'window.tile', args: { side: 'left' }, target: { app: 'Notes' } });
    expect(fastCommand('put this on the right')).toEqual({ kind: 'window.tile', args: { side: 'right' } });
    expect(fastCommand('scroll down a bit')).toEqual({ kind: 'pointer.scroll', args: { direction: 'down', amount: 1 } });
    expect(fastCommand('Desktop two.')).toEqual({ kind: 'desktop.switch', args: { n: 2 } });
    expect(fastCommand('previous desktop')).toEqual({ kind: 'desktop.switch', args: { step: -1 } });
    expect(fastCommand('go to the News tab in Safari')).toEqual({ kind: 'tab.switch', args: { title: 'News' }, target: { app: 'Safari' } });
    expect(fastCommand('Press enter.')).toEqual({ kind: 'key.press', args: { combo: 'return' } });
    expect(fastCommand('reload the page')).toEqual({ kind: 'key.shortcut', args: { name: 'reload' } });
    // Smoke test 3: the line heard in pieces, after "Alright".
    for (const said of ['. Can you refresh this page', 'Alright. Can you refresh this page', 'Okay, would you reload the page?']) expect(fastCommand(said), said).toEqual({ kind: 'key.shortcut', args: { name: 'reload' } });
    expect(fastCommand('Copy this.')).toEqual({ kind: 'clip.copy' });
  });
  it('leaves requests, questions and long lines to the operator', () => {
    for (const said of ['', 'what is on my screen', 'minimize every window I have open on all of my desktops right now', 'go back to what I had before', 'write an email to Ana', 'close TextEdit']) {
      expect(fastCommand(said), said).toBeNull();
    }
  });
  it('takes "do the same for the next two" as a repeat of what was shown', () => {
    expect(fastCommand('Now do the same for the next two.')).toEqual({ kind: 'teach.repeat', args: { times: 2 } });
    expect(fastCommand('same for the next 3 rows')).toEqual({ kind: 'teach.repeat', args: { times: 3 } });
    expect(fastCommand('same for the next ones')).toBeNull();
  });
  it('reads a new desktop, and removing the desktop Cowork made (v1.12)', () => {
    expect(fastCommand('make a new desktop')).toEqual({ kind: 'desktop.create', args: {} });
    expect(fastCommand('Create a new desktop for this.')).toEqual({ kind: 'desktop.create', args: {} });
    expect(fastCommand('remove the desktop you made')).toEqual({ kind: 'desktop.remove', args: {} });
    expect(fastCommand('remove this desktop')).toBeNull();
  });
});
