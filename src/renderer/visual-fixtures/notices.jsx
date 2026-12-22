import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../cowork/styles/skin-8bit.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import NoticeBell from '../cowork/components/NoticeBell';

/* The sidebar bell with a realistic inbox: one run waiting for an answer
   buried among nine failures of one schedule that later recovered, a stop at
   a limit, a declined run, a couple of successes, and an older question a
   later success made stale. Open with
   `npm run dev:renderer` at /notices-fixture.html and click the bell; add
   ?theme=dark for the dark pass. */

const MIN = 60_000;
const at = (minutesAgo) => new Date(Date.now() - minutesAgo * MIN).toISOString();
let seq = 0;
const notice = (kind, subject, minutesAgo, { scheduleId, outcome, read } = {}) => {
  seq += 1;
  return {
    id: `n${seq}`,
    kind: `scheduled_run.${kind}`,
    subject,
    target: { scheduleId, runId: `r${seq}`, conversationId: `c${seq}`, ...(outcome ? { outcome } : {}) },
    fallback: null,
    createdAt: at(minutesAgo),
    readAt: read ? at(minutesAgo - 1) : null,
  };
};

const digest = (minutesAgo) => notice('failed', 'Weekly Linear digest', minutesAgo, { scheduleId: 's-digest' });
const NOTICES = [
  notice('succeeded', 'Weekly Linear digest', 12, { scheduleId: 's-digest' }),
  digest(70), digest(130),
  notice('failed', 'Inbox triage', 160, { scheduleId: 's-inbox', outcome: 'waiting_for_user' }),
  digest(190), digest(250), digest(310),
  notice('stopped', 'Competitor price scan', 340, { scheduleId: 's-prices' }),
  digest(370), digest(430), digest(490), digest(550),
  notice('failed', 'Draft board update', 600, { scheduleId: 's-board', outcome: 'task_refused', read: true }),
  notice('succeeded', 'Morning calendar brief', 720, { scheduleId: 's-brief', read: true }),
  notice('succeeded', 'Morning calendar brief', 2160, { scheduleId: 's-brief', read: true }),
  notice('failed', 'Morning calendar brief', 2880, { scheduleId: 's-brief', outcome: 'waiting_for_user', read: true }),
];

function Fixture() {
  const [notices, setNotices] = useState(NOTICES);
  const unreadCount = notices.filter((n) => !n.readAt).length;
  const markRead = (ids) => setNotices((list) => list.map((n) => (ids.includes(n.id) && !n.readAt ? { ...n, readAt: new Date().toISOString() } : n)));
  return (
    <div style={{ padding: 24 }}>
      <NoticeBell
        available
        unreadCount={unreadCount}
        notices={notices}
        listStatus="ready"
        showList={() => {}}
        openNotice={(n, related = []) => markRead([n, ...related].map((x) => x.id))}
        markAllRead={() => markRead(notices.map((n) => n.id))}
      />
    </div>
  );
}

document.body.dataset.theme = new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light';
document.body.style.background = 'var(--bg)';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Fixture />
  </StrictMode>,
);
