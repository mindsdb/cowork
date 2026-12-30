import { describe, expect, it } from 'vitest';
import { plainText, addStepSources, allTurnSources, citedSourceNumbers, citedTurnSources, parseStepSources, parseWebSources } from './webSources';

const EVENT = {
  type: 'response.web_sources',
  query: 'when was the airplane invented',
  search_ms: 280,
  route: 'direct',
  sources: [
    { n: 2, url: 'https://www.nasa.gov/wright', site: 'nasa.gov', title: 'Wright Flyer', quote: 'the first powered flight', published_date: '2023-05-01' },
    { n: 1, url: 'https://airandspace.si.edu/x', site: 'airandspace.si.edu', title: 'The Wright Brothers', quote: 'On December 17, 1903…', published_date: null },
  ],
};

describe('parseWebSources', () => {
  it('reads the event, sources in order of n', () => {
    const parsed = parseWebSources(EVENT);
    expect(parsed).toMatchObject({ query: 'when was the airplane invented', searchMs: 280, route: 'direct' });
    expect(parsed?.sources.map((s) => s.n)).toEqual([1, 2]);
    expect(parsed?.sources[1]).toEqual({
      n: 2, url: 'https://www.nasa.gov/wright', site: 'nasa.gov', title: 'Wright Flyer', quote: 'the first powered flight', publishedDate: '2023-05-01', icon: null, flagged: false,
    });
  });

  it('reads the agent route, and any other route as direct', () => {
    expect(parseWebSources({ ...EVENT, route: 'agent' })?.route).toBe('agent');
    expect(parseWebSources({ ...EVENT, route: 'other' })?.route).toBe('direct');
  });

  it('drops sources without a number, a web address, or with a repeated number', () => {
    const parsed = parseWebSources({
      ...EVENT,
      sources: [
        { n: 1, url: 'https://a.example/x' },
        { n: 1, url: 'https://b.example/x' },
        { n: 0, url: 'https://c.example/x' },
        { n: 3, url: 'javascript:alert(1)' },
        { url: 'https://d.example/x' },
      ],
    });
    expect(parsed?.sources).toEqual([
      { n: 1, url: 'https://a.example/x', site: 'a.example', title: '', quote: '', publishedDate: null, icon: null, flagged: false },
    ]);
  });

  it('is null when nothing can be shown', () => {
    expect(parseWebSources({ ...EVENT, sources: [] })).toBeNull();
    expect(parseWebSources({ type: 'response.web_sources' })).toBeNull();
    expect(parseWebSources(null)).toBeNull();
  });

  it('keeps no search time it cannot read', () => {
    expect(parseWebSources({ ...EVENT, search_ms: 'fast' })?.searchMs).toBeNull();
  });
});

describe('citedSourceNumbers', () => {
  const sources = parseWebSources(EVENT);

  it('reads the numbers the answer cites, once each, in order', () => {
    expect(citedSourceNumbers('On December 17, 1903 [2][1], and again [2].', sources)).toEqual([1, 2]);
  });

  it('ignores numbers no source has, and an answer with no sources', () => {
    expect(citedSourceNumbers('See [7] and [12].', sources)).toEqual([]);
    expect(citedSourceNumbers('See [1].', null)).toEqual([]);
    expect(citedSourceNumbers('', sources)).toEqual([]);
  });

  it('counts none on an agent turn, whose answer was never told to cite [n]', () => {
    expect(citedSourceNumbers('See [1].', { ...sources!, route: 'agent' })).toEqual([]);
  });

  it('counts a citation only once it is whole, as the answer streams', () => {
    expect(citedSourceNumbers('first flight [', sources)).toEqual([]);
    expect(citedSourceNumbers('first flight [1', sources)).toEqual([]);
    expect(citedSourceNumbers('first flight [1]', sources)).toEqual([1]);
  });
});

describe('source icons', () => {
  const iconOf = (icon: unknown) => parseWebSources({ sources: [{ n: 1, url: 'https://a.example/x', icon }] })?.sources[0].icon;

  it('keeps a base64 data:image icon', () => {
    expect(iconOf('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==')).toBe('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==');
    expect(iconOf('data:image/svg+xml;base64,PHN2Zy8+')).toBe('data:image/svg+xml;base64,PHN2Zy8+');
    expect(iconOf('data:image/avif;base64,AAAAIGZ0eXBhdmlm')).toBe('data:image/avif;base64,AAAAIGZ0eXBhdmlm');
  });

  it('drops anything else: a remote address, another type, or no icon', () => {
    expect(iconOf('https://a.example/favicon.ico')).toBeNull();
    expect(iconOf('data:text/html;base64,PGgxPg==')).toBeNull();
    expect(iconOf('data:image/png,not-base64 <x>')).toBeNull();
    expect(iconOf(undefined)).toBeNull();
  });
});

describe('agent step sources', () => {
  const hit = (n: number, host: string) => ({ n, url: `https://www.${host}/p${n}`, site: host });
  const pre = parseWebSources({ route: 'agent', sources: [hit(1, 'nasa.gov')] });
  const steps = addStepSources(null, parseStepSources({ origin: 'agent_step', sources: [hit(2, 'loc.gov'), hit(3, 'britannica.com')], cited_urls: ['https://britannica.com/p3/'] })!, 'tool:t');

  it('reads an update, and drops one with nothing to show or count', () => {
    expect(parseStepSources({ origin: 'agent_step', tool_use_id: 't', sources: [hit(2, 'loc.gov')] })).toMatchObject({ toolUseId: 't', citedUrls: [] });
    expect(parseStepSources({ origin: 'agent_step', tool_use_id: null, sources: [], cited_urls: [] })).toBeNull();
  });

  it('merges the pre-search and step sources by number', () => {
    expect(allTurnSources(pre, steps).map((s) => s.n)).toEqual([1, 2, 3]);
  });

  it("cites a cited URL (www, slash and hash aside), or a page or site the answer links to", () => {
    expect([...citedTurnSources('', pre, steps)]).toEqual([3]);
    expect([...citedTurnSources('More at https://nasa.gov/elsewhere.', pre, steps)].sort()).toEqual([1, 3]);
    expect([...citedTurnSources('Per [1].', pre, steps)]).toEqual([3]);
  });

  it('keeps [n] citations for a direct answer', () => {
    const direct = parseWebSources({ route: 'direct', sources: [hit(1, 'nasa.gov'), hit(2, 'loc.gov')] });
    expect([...citedTurnSources('Per [2].', direct, null)]).toEqual([2]);
  });
});

describe('plainText', () => {
  it('strips the markdown a page snippet can carry', () => {
    expect(plainText('## Enterprise intelligence for **every** team')).toBe('Enterprise intelligence for every team');
    expect(plainText('# Salesforce\n- Fast\n- Secure\n1. First')).toBe('Salesforce Fast Secure First');
    expect(plainText('Read [the docs](https://x.example/docs) and ![logo](a.png) `npm i` _now_ *here* ~~old~~')).toBe('Read the docs and logo npm i now here old');
    expect(plainText('> quoted <b>bold</b>')).toBe('quoted bold');
  });

  it('keeps ordinary text, snake_case and arithmetic alone', () => {
    expect(plainText('Use snake_case_names and 2*3*4 = 24.')).toBe('Use snake_case_names and 2*3*4 = 24.');
    expect(plainText(null)).toBe('');
  });

  it('applies to the cards\' quotes and titles', () => {
    const parsed = parseWebSources({ sources: [{ n: 1, url: 'https://a.example', title: '# Salesforce', quote: '## Enterprise **AI**' }] });
    expect(parsed?.sources[0]).toMatchObject({ title: 'Salesforce', quote: 'Enterprise AI' });
  });
});

describe('flagged sources', () => {
  const flagged = parseWebSources({ route: 'direct', sources: [
    { n: 1, url: 'https://a.example/p', site: 'a.example' },
    { n: 2, url: 'https://b.example/p', site: 'b.example', flagged: true },
  ] });

  it('reads flagged only when the server says true', () => {
    expect(flagged?.sources.map((s) => s.flagged)).toEqual([false, true]);
  });

  it('never counts a flagged source as cited, by [n] or by URL', () => {
    expect(citedSourceNumbers('Per [1] and [2].', flagged)).toEqual([1]);
    const steps = addStepSources(null, parseStepSources({ origin: 'agent_step', sources: [{ n: 3, url: 'https://c.example/p', flagged: true }], cited_urls: ['https://c.example/p'] })!, 'tool:t');
    expect([...citedTurnSources('See https://b.example/p.', { ...flagged!, route: 'agent' }, steps)]).toEqual([]);
  });
});

