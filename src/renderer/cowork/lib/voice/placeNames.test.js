import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { arrivedAt, closestPlaces, placeLabels, placeName, placeTokens, ratio, resolvePlace, sayLabel, spokenPlace } from './placeNames';

// The server's resolver cases (cowork-server draft.12 fixtures/place_names.json): client and server agree on every one.
const { cases, place_name: placeNameCases, arrived: arrivedCases } = JSON.parse(readFileSync(join(__dirname, '../../../../../tests/voice-computer/recorded/place_names.json'), 'utf8'));

describe('resolvePlace (ENG-5836, the owner\'s 18:33 call: "daily dot" for acme_daily_stats)', () => {
  it.each(cases.map((c) => [c.spoken, c]))('"%s"', (_spoken, c) => {
    const got = resolvePlace(c.spoken, c.labels);
    if (c.want) expect(got).toEqual({ label: c.want });
    else if (c.ask) expect(got).toEqual({ ask: c.ask });
    else expect(got).toEqual({});
  });
  it.each(placeNameCases.map((c) => [c.label, c]))('the place label "%s" (place_name)', (_label, c) => {
    expect(placeName(c.label)).toBe(c.name);
  });
  // #1485 2c36d1b80 (the owner's 03:33 call): arrival by the resolver's matcher, words run together either way.
  it.each(arrivedCases.map((c) => [`${c.spoken} / ${c.window}`, c]))('arrived: %s', (_name, c) => {
    expect(arrivedAt({ stage: { window: c.window, elements: [] } }, c.label, c.spoken)).toBe(c.want);
  });
  it('one place per row: a channel and its details button count once, "x, 3 unread" is x', () => {
    const given = { stage: { elements: [
      { role: 'row', label: 'acme_daily_stats, 3 unread' }, { role: 'button', label: 'Channel details for acme_daily_stats' },
      { role: 'row', label: 'acme_daily_stats' }, { role: 'statictext', label: 'Did anyone check the numbers?' }, { role: 'row', label: 'design' }] } };
    expect(placeLabels(given)).toEqual(['acme_daily_stats', 'design']);
  });
  it('drops the words that never name a place, and spells like difflib', () => {
    expect(placeTokens('the Slack channel')).toEqual([]);
    expect(placeTokens('#acme_daily-stats')).toEqual(['acme', 'daily', 'stats']);
    expect(ratio('desing', 'design')).toBeCloseTo(0.8333, 3);
    expect(ratio('', '')).toBe(1);
  });
});

describe("the place said, and whether it's there (the owner's 19:42 call)", () => {
  const L = ['general', 'random', 'acme_daily_stats', 'acme_weekly', 'design', 'Dana Example'];
  it.each([
    ['Then, go to the channel that says daily stats', 'daily stats'],
    ['Open the channel named Daily stats in Slack.', 'Daily stats'],
    ['Open the Slack channel named Acme Daily Stats. Acme Daily Stats', 'Acme Daily Stats'],
    ['Daily stats. Acme Daily Stats. Go to that channel', 'Acme Daily Stats'],
    ["what's new in the daily stats channel", 'daily stats'],
    ['go to my day map', 'day map'],
    ['go to Slack', ''],
    ['the Slack channel', ''],
  ])('"%s" names %j', (text, want) => {
    expect(spokenPlace(text)).toBe(want);
  });
  it('arrives by the title or a heading, never the app; asks with the nearest real rows', () => {
    expect(arrivedAt({ stage: { window: 'acme_daily_stats (Channel) - Acme - Slack' } }, 'acme_daily_stats', '')).toBe(true);
    expect(arrivedAt({ stage: { window: 'general - Acme - Slack', elements: [{ role: 'heading', label: 'acme_daily_stats' }] } }, 'acme_daily_stats', '')).toBe(true);
    expect(arrivedAt({ stage: { window: '! New message - Acme - Slack' } }, 'acme_daily_stats', 'daily stats')).toBe(false);
    expect(closestPlaces('day map', L)).toEqual(['acme_daily_stats']);
    expect(closestPlaces('marketing', L)).toEqual([]);
    expect(sayLabel('acme_daily_stats')).toBe('acme daily stats');
    expect(placeLabels({ stage: { elements: [{ role: 'row', label: 'general' }, { role: 'button', label: 'Send', enabled: false }, { role: 'textfield', label: 'Message' }, { role: 'radiobutton', label: 'design' }] } })).toEqual(['general', 'design']);
  });
});

// The owner's 03:33 call (#1485 2c36d1b80): the arrival target is the channel, never the app.
describe('spokenPlace: the name after called / named / call / about', () => {
  it.each([
    ['Open the Slack channel called Acme Hub daily stats.', 'Acme Hub daily stats'],
    ["And there's a channel there call daily stats or something like that.", 'daily stats'],
    ['the channel about acme payments', 'acme payments'],
    ['Go to the Slack channel', ''],
  ])('"%s" → "%s"', (said, want) => {
    expect(spokenPlace(said)).toBe(want);
  });
});
