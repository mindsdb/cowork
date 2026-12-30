import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../cowork/styles/skin-8bit.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import ChatView from '../cowork/views/ChatView';
import { answerBody, initialStreamState, reduceStream, visibleFirstTake } from '../cowork/lib/responseStreamAdapter';

/* The evidence panel for a turn that rests on a web search (ENG-6076), in the
   real chat, fed through the real stream reducer. Open with
   `npm run dev:renderer` at /evidence-fixture.html and pick a case:

     ?case=searching  the server's searching step, before the sources
     ?case=streaming  the cards are up, no answer text yet
     ?case=cited      the answer streams; the cards it cites light up
     ?case=done       a finished direct turn: the Sources footer after it
     ?case=agent      the agent took the turn: "Found so far" above its
                      steps, and each step's sources under it
     ?case=agent-done the agent's finished turn: "Worked for … · N sources",
                      the answer, the Sources footer
     ?case=live       the whole turn replayed on a timer, folding at the end
                      (the default)

   Add ?footer=open to start the footer open (the choice kept on this device).

   Add ?theme=dark for the dark pass, and ?csp=app for the app's image policy
   (data: URIs only), which the icons below pass. Each source's icon is the
   data:image URI the server sends: [2] carries one that does not decode and
   [5] none, so both show the globe. */

const params = new URLSearchParams(window.location.search);
const CASE = params.get('case') || 'live';

if (params.get('csp') === 'app') {
  const meta = document.createElement('meta');
  meta.httpEquiv = 'Content-Security-Policy';
  meta.content = "img-src 'self' data: blob:";
  document.head.prepend(meta);
}

try {
  if (params.get('footer') === 'open') localStorage.setItem('cowork.evidence.open', '1');
  else localStorage.removeItem('cowork.evidence.open');
} catch { /* storage blocked */ }

const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
document.body.dataset.theme = theme;
document.body.dataset.skin = 'normal';
document.body.classList.add(theme === 'dark' ? 'gf-theme-dark' : 'gf-theme-light');
document.body.style.margin = '0';
document.body.style.background = 'var(--bg)';

/* A letter on a colored tile, as the server's data:image URI. */
const icon = (letter, color) => `data:image/svg+xml;base64,${btoa(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="${color}"/><text x="8" y="12" font-family="Arial" font-size="11" font-weight="700" text-anchor="middle" fill="#fff">${letter}</text></svg>`,
)}`;
const BROKEN_ICON = 'data:image/png;base64,AAAA';

const QUESTION = 'when was the airplane invented';
const SOURCES = {
  type: 'response.web_sources',
  query: QUESTION,
  search_ms: 280,
  route: 'direct',
  sources: [
    { n: 1, url: 'https://airandspace.si.edu/exhibitions/wright-brothers', site: 'airandspace.si.edu', title: 'The Wright Brothers & The Invention of the Aerial Age', quote: 'On December 17, 1903, Wilbur and Orville Wright made four brief flights at Kitty Hawk with their first powered aircraft.', published_date: null, icon: icon('S', '#2f6f9f') },
    { n: 2, url: 'https://www.nasa.gov/wright-brothers', site: 'nasa.gov', title: 'The Wright Brothers: First Flight', quote: '…the first powered, sustained and controlled airplane flight lasted 12 seconds and covered 120 feet.', published_date: '2023-12-17', icon: BROKEN_ICON },
    { n: 3, url: 'https://www.britannica.com/technology/airplane', site: 'britannica.com', title: 'Airplane | Definition, Types, Mechanics', quote: 'An airplane is any of a class of fixed-wing aircraft that is heavier than air, propelled by a screw propeller or a high-velocity jet.', published_date: '2024-08-02', icon: icon('B', '#c2410c') },
    { n: 4, url: 'https://en.wikipedia.org/wiki/Wright_Flyer', site: 'en.wikipedia.org', title: 'Wright Flyer', // Raw markdown, as a page snippet can carry it: the card shows it as plain text.
      quote: '## The Wright Flyer\nThe Wright Flyer was the **first** successful heavier-than-air [powered aircraft](https://en.wikipedia.org/wiki/Aircraft).', published_date: null, icon: icon('W', '#334155') },
    { n: 5, url: 'https://www.loc.gov/wright-brothers', site: 'loc.gov', title: 'Wilbur and Orville Wright Papers', quote: '', published_date: null },
  ],
};
const ANSWER = 'The Wright brothers made the first controlled, powered airplane flight on **December 17, 1903** [1][2], near Kitty Hawk, North Carolina. The flight lasted 12 seconds and covered 120 feet [2]; by the end of the day Wilbur had flown 852 feet in 59 seconds [1].';

const created = (harness) => ({ type: 'response.created', response: { id: 'resp-1' }, conversation_id: 'conv-fixture', harness });
const deltas = (text, size = 18) => Array.from({ length: Math.ceil(text.length / size) }, (_, i) => ({ type: 'response.output_text.delta', delta: text.slice(i * size, (i + 1) * size) }));
const completed = { type: 'response.completed', response: { output: [{ content: [{ text: ANSWER }] }] } };

/* Stamped 1.2 s apart, so the steps and the "Worked for" line read real durations. */
const T0 = Date.now() - 60_000;
const reduce = (events) => events.reduce((s, e, i) => reduceStream(s, { at_ms: T0 + i * 1200, ...e }, () => Date.now()), initialStreamState());

/* The rows App builds from the reducer: the live row while it runs, the
   finished message once it is done. */
const streamingRow = (state, extra = {}) => ({
  role: '_streaming',
  content: answerBody(state),
  steps: state.steps,
  currentThought: state.currentThought,
  firstTake: visibleFirstTake(state.firstTake),
  webSources: state.webSources,
  webSearching: state.webSearching,
  stepSources: state.stepSources,
  startedAt: state.startedAt,
  streamStatus: state.status,
  harness: state.harness,
  ...extra,
});
const finishedRow = (state, extra = {}) => ({
  role: 'assistant',
  id: 'a1',
  content: answerBody(state),
  steps: state.steps,
  startedAt: state.startedAt,
  endedAt: state.endedAt,
  harness: state.harness,
  ...(state.webSources ? { webSources: state.webSources } : {}),
  ...(state.stepSources ? { stepSources: state.stepSources } : {}),
  ...extra,
});


/* An agent turn: the pre-search ("Found so far"), then two steps that search
   the web, each reporting what it found (origin "agent_step", numbered
   turn-wide: [2] again keeps its number), then the answer. */
const pad = (id, label) => [
  { type: 'response.in_progress', thought_role: 'thought.scratchpad.start', tool_use_id: id },
  { type: 'response.in_progress', thought_role: 'thought.scratchpad.end', tool_use_id: id, content: JSON.stringify({ one_line_description: label, name: 'research', code: 'web_search(...)' }) },
];
const done = (id) => ({ type: 'response.in_progress', thought_role: 'thought.progress', phase: 'scratchpad_done', tool_use_id: id });
const stepUpdate = (id, sources, cited = []) => ({ type: 'response.web_sources', origin: 'agent_step', tool_use_id: id, query: QUESTION, sources, cited_urls: cited });
const AGENT_ANSWER = 'The first powered, controlled flight was made by the Wright brothers on December 17, 1903, at Kill Devil Hills near Kitty Hawk. Their own notebooks, kept at the [Library of Congress](https://www.loc.gov/collections/wilbur-and-orville-wright-papers/), log four flights that day, the longest 852 feet in 59 seconds.';
const AGENT_EVENTS = [
  created('anton'),
  { ...SOURCES, route: 'agent' },
  { type: 'response.first_take.delta', delta: "I'll check a few primary sources on the first powered flight and put together a short timeline." },
  ...pad('toolu_news', 'Search news coverage of the first flight'),
  stepUpdate('toolu_news', [
    { n: 6, url: 'https://www.smithsonianmag.com/history/wright-brothers', site: 'smithsonianmag.com', title: 'The Wright Brothers’ First Flight', quote: 'Orville piloted the first flight, which lasted 12 seconds; Wilbur flew the last and longest.', published_date: '2019-12-17', icon: icon('M', '#7c3aed') },
    { n: 7, url: 'https://www.history.com/news/wright-brothers-first-flight', site: 'history.com', title: 'The Wright Brothers’ First Flight', quote: 'Five local men watched the flights from the dunes at Kill Devil Hills.', published_date: null, icon: icon('H', '#b91c1c') },
    { n: 8, url: 'https://www.npr.org/wright', site: 'npr.org', title: 'Kitty Hawk, 120 Years On', quote: 'The 1903 Flyer now hangs in the National Air and Space Museum.', published_date: '2023-12-17', icon: icon('N', '#1d4ed8') },
  ]),
  done('toolu_news'),
  ...pad('toolu_papers', "Read the Wrights' own notebooks"),
  stepUpdate('toolu_papers', [
    { n: 2, ...SOURCES.sources[1] },
    { n: 9, url: 'https://www.loc.gov/collections/wilbur-and-orville-wright-papers/', site: 'loc.gov', title: 'Wilbur and Orville Wright Papers', quote: 'Diaries and notebooks, 1900–1905: the flights of December 17, timed and measured.', published_date: null },
  ], ['https://airandspace.si.edu/exhibitions/wright-brothers']),
];
const AGENT_MID = AGENT_EVENTS.length;
AGENT_EVENTS.push(done('toolu_papers'), ...deltas(AGENT_ANSWER), { type: 'response.completed', response: { output: [{ content: [{ text: AGENT_ANSWER }] }] } });

function rowsFor(name) {
  const direct = [created('cowork-direct'), SOURCES];
  if (name === 'searching') {
    return [streamingRow(reduce([created('cowork-direct'), {
      type: 'response.in_progress', thought_role: 'thought.progress', phase: 'web_search', content: 'Searching the web', query: QUESTION,
    }]))];
  }
  if (name === 'streaming') return [streamingRow(reduce(direct))];
  if (name === 'cited') return [streamingRow(reduce([...direct, ...deltas(ANSWER.slice(0, 120))]))];
  if (name === 'done') return [finishedRow(reduce([...direct, ...deltas(ANSWER), completed]))];
  if (name === 'agent') return [streamingRow(reduce(AGENT_EVENTS.slice(0, AGENT_MID)))];
  if (name === 'agent-done') return [finishedRow(reduce(AGENT_EVENTS))];
  return [];
}

/* ?case=live: the turn as it arrives, through the same reducer. */
function useLiveRows() {
  const [rows, setRows] = useState([]);
  useEffect(() => {
    const events = [created('cowork-direct'), SOURCES, ...deltas(ANSWER, 6), completed];
    let state = initialStreamState();
    let i = 0;
    let timer;
    const next = () => {
      state = reduceStream(state, events[i], () => Date.now());
      i += 1;
      const done = state.status === 'done';
      setRows(done ? [finishedRow(state, { _justFinishedAt: Date.now() })] : [streamingRow(state)]);
      if (!done) timer = setTimeout(next, i === 2 ? 1200 : 45);
    };
    timer = setTimeout(next, 400);
    return () => clearTimeout(timer);
  }, []);
  return rows;
}

function Fixture() {
  const live = useLiveRows();
  const rows = CASE === 'live' ? live : rowsFor(CASE);
  const streaming = rows.some((m) => m.role === '_streaming');
  const task = {
    id: 'conv-fixture',
    title: 'Airplane',
    status: streaming ? 'active' : 'idle',
    messages: [{ id: 'u1', role: 'user', content: QUESTION }, ...rows],
  };
  return (
    <div style={{ height: '100vh' }}>
      <ChatView task={task} isStreaming={streaming} />
    </div>
  );
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Fixture />
  </StrictMode>,
);
