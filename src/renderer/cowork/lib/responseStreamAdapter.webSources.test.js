// The web search a turn's answer rests on (ENG-6076): the reducer keeps it,
// a reload rebuilds it from the saved events, and the answer's [n] markers
// say which sources it cited.
import { describe, expect, it } from 'vitest';
import { answerBody, initialStreamState, reduceStream } from './responseStreamAdapter';
import { hydrateMessagesFromServerEvents } from './conversationHistory';
import { citedSourceNumbers } from './webSources';

const SOURCES = {
  type: 'response.web_sources',
  query: 'weather in SF today',
  search_ms: 310,
  route: 'direct',
  sources: [
    { n: 1, url: 'https://weather.gov/sf', site: 'weather.gov', title: 'SF forecast', quote: 'Sunny, high of 64°F.', published_date: '2026-12-29' },
    { n: 2, url: 'https://www.accuweather.com/sf', site: 'accuweather.com', title: 'San Francisco weather', quote: 'Clear skies all day.', published_date: null },
    { n: 3, url: 'https://www.wunderground.com/sf', site: 'wunderground.com', title: 'SF conditions', quote: '', published_date: null },
  ],
};

const reduceAll = (events) => events.reduce((s, e) => reduceStream(s, e, () => 1000), initialStreamState());
const created = () => ({ type: 'response.created', response: { id: 'r1' }, harness: 'cowork-direct' });

describe('response.web_sources', () => {
  it('starts with none', () => {
    expect(initialStreamState().webSources).toBeNull();
  });

  it('keeps the search on the turn', () => {
    const state = reduceAll([{ type: 'response.created', response: { id: 'r1' }, harness: 'cowork-direct' }, SOURCES]);
    expect(state.webSources).toMatchObject({ query: 'weather in SF today', searchMs: 310, route: 'direct' });
    expect(state.webSources.sources.map((s) => s.site)).toEqual(['weather.gov', 'accuweather.com', 'wunderground.com']);
  });

  it('ignores an event with no usable sources', () => {
    const state = reduceAll([{ type: 'response.created', response: { id: 'r1' } }, { ...SOURCES, sources: [] }]);
    expect(state.webSources).toBeNull();
  });

  it('takes a later event in place of the first (the direct answer handed over to the agent)', () => {
    const state = reduceAll([SOURCES, { ...SOURCES, route: 'agent', sources: SOURCES.sources.slice(0, 2) }]);
    expect(state.webSources.route).toBe('agent');
    expect(state.webSources.sources.map((src) => src.n)).toEqual([1, 2]);
  });

  it('lights up each source as the answer cites it', () => {
    let state = reduceAll([{ type: 'response.created', response: { id: 'r1' }, harness: 'cowork-direct' }, SOURCES]);
    const cited = () => citedSourceNumbers(answerBody(state), state.webSources);
    expect(cited()).toEqual([]);
    state = reduceStream(state, { type: 'response.output_text.delta', delta: "It's sunny today [" }, () => 1000);
    expect(cited()).toEqual([]);
    state = reduceStream(state, { type: 'response.output_text.delta', delta: '1], with clear skies [2' }, () => 1000);
    expect(cited()).toEqual([1]);
    state = reduceStream(state, { type: 'response.output_text.delta', delta: '].' }, () => 1000);
    expect(cited()).toEqual([1, 2]);
    state = reduceStream(state, { type: 'response.completed', response: { output: [{ content: [{ text: answerBody(state) }] }] } }, () => 2000);
    expect(state.webSources.sources).toHaveLength(3);
    expect(cited()).toEqual([1, 2]);
  });

  it('is rebuilt from the saved events on reload', () => {
    const [turn] = hydrateMessagesFromServerEvents([
      { role: 'assistant', id: 'a1', content: "It's sunny [1].", events: [
        { type: 'response.created', response: { id: 'r1' }, harness: 'cowork-direct' },
        SOURCES,
        { type: 'response.output_text.delta', delta: "It's sunny [1]." },
        { type: 'response.completed' },
      ] },
    ]);
    expect(turn.webSources).toMatchObject({ route: 'direct', searchMs: 310 });
    expect(citedSourceNumbers(turn.content, turn.webSources)).toEqual([1]);
  });

  it('adds no field when the turn had no search', () => {
    const [turn] = hydrateMessagesFromServerEvents([
      { role: 'assistant', id: 'a1', content: 'hi', events: [{ type: 'response.completed' }] },
    ]);
    expect(turn).not.toHaveProperty('webSources');
  });
});

describe('the searching step', () => {
  const SEARCHING = { type: 'response.in_progress', thought_role: 'thought.progress', phase: 'web_search', content: 'Searching the web', message: '', tool_use_id: '' };

  it('shows while the search runs, and gives way to the sources', () => {
    let state = reduceAll([created(), SEARCHING]);
    expect(state.webSearching).toMatchObject({ query: '' });
    expect(state.steps).toEqual([]);
    state = reduceStream(state, SOURCES, () => 1000);
    expect(state.webSearching).toBeNull();
    expect(state.webSources).not.toBeNull();
  });

  it('carries a query when the step names one', () => {
    expect(reduceAll([created(), { ...SEARCHING, query: 'weather in SF today' }]).webSearching.query).toBe('weather in SF today');
  });

  it('goes when the answer starts without sources', () => {
    const state = reduceAll([created(), SEARCHING, { type: 'response.output_text.delta', delta: 'It is sunny.' }]);
    expect(state.webSearching).toBeNull();
    expect(state.webSources).toBeNull();
  });

  it('goes when the turn ends, and never comes back after the sources', () => {
    expect(reduceAll([created(), SEARCHING, { type: 'response.completed' }]).webSearching).toBeNull();
    expect(reduceAll([created(), SOURCES, SEARCHING]).webSearching).toBeNull();
  });
});
