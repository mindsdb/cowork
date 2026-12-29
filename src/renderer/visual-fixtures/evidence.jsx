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
     ?case=done       a finished turn: the folded line above the answer
     ?case=agent      the agent took the turn: "Found so far" above its steps
     ?case=live       the whole turn replayed on a timer, folding at the end
                      (the default)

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
    { n: 4, url: 'https://en.wikipedia.org/wiki/Wright_Flyer', site: 'en.wikipedia.org', title: 'Wright Flyer', quote: 'The Wright Flyer was the first successful heavier-than-air powered aircraft.', published_date: null, icon: icon('W', '#334155') },
    { n: 5, url: 'https://www.loc.gov/wright-brothers', site: 'loc.gov', title: 'Wilbur and Orville Wright Papers', quote: '', published_date: null },
  ],
};
const ANSWER = 'The Wright brothers made the first controlled, powered airplane flight on **December 17, 1903** [1][2], near Kitty Hawk, North Carolina. The flight lasted 12 seconds and covered 120 feet [2]; by the end of the day Wilbur had flown 852 feet in 59 seconds [1].';

const created = (harness) => ({ type: 'response.created', response: { id: 'resp-1' }, conversation_id: 'conv-fixture', harness });
const deltas = (text, size = 18) => Array.from({ length: Math.ceil(text.length / size) }, (_, i) => ({ type: 'response.output_text.delta', delta: text.slice(i * size, (i + 1) * size) }));
const completed = { type: 'response.completed', response: { output: [{ content: [{ text: ANSWER }] }] } };

const reduce = (events) => events.reduce((s, e) => reduceStream(s, e, () => Date.now()), initialStreamState());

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
  ...extra,
});

const cell = (id, label, status = 'completed') => ({
  id, label, badge: 'Script', icon: 'code', status, startedAt: Date.now() - 4000, completedAt: status === 'completed' ? Date.now() - 2000 : null,
  data: { one_line_description: label, name: 'research', code: 'print(1)' }, output: '', result: null,
  _isScratchpad: true, _isToolCall: false, _scratchpadTabId: 'research', _toolUseId: id,
});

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
  if (name === 'agent') {
    const state = reduce([
      created('anton'),
      { ...SOURCES, route: 'agent' },
      { type: 'response.first_take.delta', delta: "I'll check a few primary sources on the first powered flight and put together a short timeline." },
    ]);
    return [streamingRow(state, {
      steps: [cell('s1', 'Read the Smithsonian exhibit page'), cell('s2', 'Compare dates across sources', 'in_progress')],
      streamStatus: 'thinking',
    })];
  }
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
