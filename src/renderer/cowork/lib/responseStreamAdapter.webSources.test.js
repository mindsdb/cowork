// The web search a turn's answer rests on (ENG-6076): the reducer keeps it,
// a reload rebuilds it from the saved events, and the answer's [n] markers
// say which sources it cited.
import { describe, expect, it } from 'vitest';
import { answerBody, initialStreamState, reduceStream } from './responseStreamAdapter';
import { hydrateMessagesFromServerEvents } from './conversationHistory';
import { citedSourceNumbers, sourcesForStep } from './webSources';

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

  it('keeps the turn key when the sources are sent again (the icons arrived)', () => {
    const first = reduceAll([SOURCES]);
    const again = reduceStream(first, { ...SOURCES, sources: SOURCES.sources.map((s) => ({ ...s, icon: 'data:image/png;base64,iVBORw0KGgo=' })) }, () => 1000);
    expect(again.webSources).not.toBe(first.webSources);
    expect(again.webSources.turnKey).toBe(first.webSources.turnKey);
    expect(again.webSources.sources[0].icon).toBe('data:image/png;base64,iVBORw0KGgo=');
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

describe('agent step updates (origin "agent_step")', () => {
  const hit = (n, host) => ({ n, url: `https://${host}/p${n}`, site: host, title: host, quote: `From ${host}.` });
  const update = (toolUseId, sources, cited = []) => ({ type: 'response.web_sources', origin: 'agent_step', tool_use_id: toolUseId, query: 'q', sources, cited_urls: cited });
  const start = (id, toolUseId) => ({ type: 'response.in_progress', thought_role: 'thought.scratchpad.start', tool_use_id: toolUseId, content: '{"one_line_description":"Search"}' });
  const agentCreated = { type: 'response.created', response: { id: 'r2' }, harness: 'anton' };

  it('adds the sources to the turn and lists them under the step that found them', () => {
    const state = reduceAll([agentCreated, start('s1', 'toolu_a'), update('toolu_a', [hit(1, 'nasa.gov'), hit(2, 'loc.gov')])]);
    expect(state.webSources).toBeNull();
    expect(state.stepSources.sources.map((x) => x.n)).toEqual([1, 2]);
    const step = state.steps.find((x) => x._toolUseId === 'toolu_a');
    expect(sourcesForStep(state.stepSources, step).map((x) => x.site)).toEqual(['nasa.gov', 'loc.gov']);
  });

  it('keeps numbering turn-wide: a known number is not added twice, but the new step still lists it', () => {
    const state = reduceAll([
      agentCreated, SOURCES,
      start('s1', 'toolu_a'), update('toolu_a', [hit(4, 'nasa.gov')]),
      start('s2', 'toolu_b'), update('toolu_b', [hit(4, 'nasa.gov'), hit(5, 'loc.gov')]),
    ]);
    expect(state.webSources.sources.map((x) => x.n)).toEqual([1, 2, 3]);
    expect(state.stepSources.sources.map((x) => x.n)).toEqual([4, 5]);
    expect(state.stepSources.byKey).toEqual({ 'tool:toolu_a': [4], 'tool:toolu_b': [4, 5] });
  });

  it('puts an update without a tool_use_id under the latest running step', () => {
    const state = reduceAll([agentCreated, start('s1', 'toolu_a'), update(null, [hit(1, 'nasa.gov')])]);
    const running = state.steps.at(-1);
    expect(running.status).toBe('in_progress');
    expect(sourcesForStep(state.stepSources, running).map((x) => x.n)).toEqual([1]);
  });

  it('keeps an update that arrives before any step, for the footer', () => {
    const state = reduceAll([agentCreated, update(null, [hit(1, 'nasa.gov')])]);
    expect(state.stepSources.byKey).toEqual({ turn: [1] });
  });

  it('collects the cited URLs, and ignores an empty update', () => {
    const state = reduceAll([
      agentCreated,
      update('toolu_a', [hit(1, 'nasa.gov')], ['https://nasa.gov/p1']),
      update('toolu_a', [], ['https://loc.gov/x']),
      update('toolu_a', []),
    ]);
    expect(state.stepSources.citedUrls).toEqual(['https://nasa.gov/p1', 'https://loc.gov/x']);
  });

  it('does not touch the pre-search sources or the route', () => {
    const state = reduceAll([agentCreated, { ...SOURCES, route: 'agent' }, update('toolu_a', [hit(9, 'nasa.gov')])]);
    expect(state.webSources.route).toBe('agent');
    expect(state.webSources.sources).toHaveLength(3);
  });

  it('is rebuilt from the saved events on reload', () => {
    const [turn] = hydrateMessagesFromServerEvents([
      { role: 'assistant', id: 'a2', content: 'Done.', events: [
        agentCreated, start('s1', 'toolu_a'),
        update('toolu_a', [hit(1, 'nasa.gov')], ['https://nasa.gov/p1']),
        { type: 'response.completed' },
      ] },
    ]);
    expect(turn.stepSources.sources.map((x) => x.site)).toEqual(['nasa.gov']);
    expect(sourcesForStep(turn.stepSources, turn.steps.find((x) => x._toolUseId === 'toolu_a'))).toHaveLength(1);
  });
});

