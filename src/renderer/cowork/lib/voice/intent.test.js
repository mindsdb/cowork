import { describe, expect, it } from 'vitest';
import { appsAsked, asksWhatWasDone, contradictsDone, saysNo, saysStop } from './intent';

describe('plain words (ENG-5770 owner retest)', () => {
  it('only a plain no ends the wait: "wait", "hold on", "not yet" keep the question waiting', () => {
    for (const said of ['No.', 'nope', 'Nah', 'no thanks', 'stop', 'Cancel!', 'never mind', 'nevermind']) expect(saysNo(said)).toBe(true);
    for (const said of ['wait', 'hold on', 'hang on', 'not yet', 'No, but', 'no, try the other one', '']) expect(saysNo(said)).toBe(false);
  });

  it('a plain stop is the whole last sentence, in any language, never a goal that starts with "stop"', () => {
    for (const said of ['Stop.', 'stop', 'No, stop it.', 'Okay, cancel that', 'never mind', 'Fill the form. Stop!', 'wait, stop now', 'Para.', 'arrête', 'Hör auf', 'やめて', '그만', '停止', 'Enough.', 'para, para ya', 'Stop, stop.', 'ちょっと止め', 'ちょっと、やめて']) expect(saysStop(said)).toBe(true);
    for (const said of ['stop the timer', "don't stop", 'Stop. Then open Slack', 'cancel my meeting', 'that is not enough', '', 'Go to Slack.', 'stop the timer stop', 'ちょっと待って']) expect(saysStop(said)).toBe(false);
  });

  it('"my Chrome tabs", "the Slack window": the app they mean', () => {
    expect(appsAsked('Actually, no. Show me my Chrome tabs')).toEqual([{ name: 'Chrome' }]);
    expect(appsAsked('go to the Slack window')).toEqual([{ name: 'Slack' }]);
    expect(appsAsked('go to the tab')).toEqual([]);
  });
});

describe('an app named plainly (ENG-5770 owner retest)', () => {
  it.each([
    ['To the web browser', { browser: true }],
    ['go to the web browser', { browser: true }],
    ['open the browser instead', { browser: true }],
    ['in the browser', { browser: true }],
    ['Switch to Chrome', { name: 'Chrome' }],
    ['now in Slack', { name: 'Slack' }],
    ['No, go back to Terminal.', { name: 'Terminal' }],
    ['Open the Terminal app.', { name: 'Terminal' }],
    ['open the Slack application', { name: 'Slack' }],
    ['No, not in Chrome, my terminal on my computer', { name: 'terminal' }],
    ['not in Chrome but in my terminal', { name: 'terminal' }],
    ['use my browser', { browser: true }],
  ])('"%s" names an app', (said, asked) => expect(appsAsked(said)[0]).toEqual(asked));

  it.each([
    'go to settings', 'go to the next page', 'what is in the browser?', 'fill the form with the info from the terminal', 'click send', '',
    'not in Chrome', "don't use Safari", 'type my name', 'use my email address', 'fill in my details', 'do it on my computer',
    'copy the order number from my terminal into the Chrome form',
  ])('"%s" names none', (said) => {
    expect(appsAsked(said)).toEqual([]);
  });
});

describe('what was done: asked or contradicted (the owner\'s 04:52 call)', () => {
  it('a question about what was done is a status question, never a request', () => {
    for (const said of ['Did you send it', 'did it send?', 'Is it done?', 'So did you type it', 'have you sent it yet', 'Was it sent']) expect(asksWhatWasDone(said)).toBe(true);
    for (const said of ['Send it', 'Can you type hello', 'did', 'go to the third tab', 'Do it']) expect(asksWhatWasDone(said)).toBe(false);
  });
  it('a correction of what was said is one, unless it asks for something too', () => {
    for (const said of ["no, you didn't", "Mm no, you didn't", "No. You didn't.", "that's wrong", "It didn't send", "you didn't send it", 'wrong']) expect(contradictsDone(said)).toBe(true);
    for (const said of ["no, you didn't, send it now", 'no', 'Yeah', "you didn't go to the third tab yet, go there", 'Send it', 'It is not sent', "it's not sent"]) expect(contradictsDone(said)).toBe(false);
  });
});
