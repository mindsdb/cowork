import { describe, expect, it } from 'vitest';
import { isBareStop, isGoodbye, isStopListening } from './goodbye';

describe('isGoodbye (ENG-4631)', () => {
  it.each([
    "You're dismissed.",
    'you are dismissed',
    'You can hang up now.',
    'Okay, you can hang up now, thanks.',
    'Hang up.',
    'Bye!',
    'Okay, bye bye.',
    'Thanks Anton, bye.',
    "That's all, thanks.",
    "No, that's all for now.",
    'End the call please.',
    "Great, we're done here.",
    'See you later!',
    'Adiós.',
    'Thank you so much, goodbye.',
  ])('ends the call on %j', (said) => {
    expect(isGoodbye(said)).toBe(true);
  });

  it.each([
    '',
    'Thanks.',
    'Okay.',
    'Do it later.',
    'Bye the way, also check Q3.',
    "That's all the files I need, now summarize them.",
    'Start a new task and look up our churn numbers, then bye.',
    "I'm good, how are you?",
    "I'm done with the browser.",
    'What did you find?',
    'Hang up the poster in the report.',
  ])('keeps the call on %j', (said) => {
    expect(isGoodbye(said)).toBe(false);
  });
});

describe('isStopListening (ENG-5766)', () => {
  it.each([
    'Stop listening.',
    'Stop.',
    'Okay, stop.',
    'Stop, stop!',
    'You can stop listening now, thanks.',
    "That's all.",
    "That's all, thanks.",
    'Just stop please.',
    'Stop the call.',
  ])('ends the call at once on %j', (said) => {
    expect(isStopListening(said)).toBe(true);
    expect(isGoodbye(said)).toBe(true);
  });

  it.each([
    "Don't stop the task.",
    'Stop the task.',
    'Stop it.',
    'Stop searching and show me what you found.',
    'Can you stop the browser?',
    "Don't stop.",
    'Stop by the store later.',
    'Non-stop flights to Lisbon.',
    "That's all the files I need, now summarize them.",
    'When will it stop?',
  ])('never ends the call on %j', (said) => {
    expect(isStopListening(said)).toBe(false);
    expect(isGoodbye(said)).toBe(false);
  });

  it('leaves a plain goodbye to end after its goodbye', () => {
    expect(isGoodbye('Okay, bye.')).toBe(true);
    expect(isStopListening('Okay, bye.')).toBe(false);
  });
});

describe('isBareStop (ENG-5770 overnight S5)', () => {
  it('is "stop" or "stop now" alone, with fillers: a running task takes it, not the call', () => {
    for (const said of ['Stop.', 'stop', 'Okay, stop now.', 'no stop please']) expect(isBareStop(said)).toBe(true);
    for (const said of ['stop listening', 'stop the call', "that's all", 'stop the timer', 'bye', '']) expect(isBareStop(said)).toBe(false);
  });
});
