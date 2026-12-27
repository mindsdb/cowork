// Test-only entry: the real titlebar over the real page and transcript
// scrollers, so Playwright can check how they meet (happy-dom has no layout).
// `?view=page|chat`, `?bar=0` for a phone, which has no titlebar.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import AppShell from '../../src/renderer/cowork/components/AppShell';
import AppTitlebar from '../../src/renderer/cowork/components/AppTitlebar';
import { AppHeader, AppHeaderProvider } from '../../src/renderer/cowork/components/appHeader';
import { ChatScroller } from '../../src/renderer/cowork/components/chat/ChatScroller';
import { useStickToBottom } from '../../src/renderer/cowork/components/chat/useStickToBottom';
import { Page, PageHeader } from '../../src/renderer/cowork/components/collection';
import '../../src/renderer/cowork/styles/tailwind.css';
import '../../src/renderer/cowork/styles/globals.css';

document.body.setAttribute('data-theme', 'light');
const query = new URLSearchParams(location.search);
const bar = query.get('bar') !== '0';
const rows = Array.from({ length: 40 }, (_, i) => i);

function Chat() {
  const stick = useStickToBottom();
  const [turns, setTurns] = useState(6);
  return (
    <>
      <AppHeader><span>Task</span></AppHeader>
      <ChatScroller stick={stick} className="scroll-clean">
        <div className="chat-column">
          {rows.slice(0, turns).map((i) => <p key={i} data-turn-id={i} style={{ height: 200, margin: 0 }}>Turn {i}</p>)}
        </div>
      </ChatScroller>
      <button type="button" onClick={() => { setTurns((n) => n + 1); requestAnimationFrame(() => stick.anchorLastTurn('auto')); }}>Send</button>
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <AppHeaderProvider>
    <div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
      {bar && <AppTitlebar />}
      <AppShell isMobile={false} mainBg="transparent" mobileShellProps={{}}>
        <div className="workspace-mode-panel">
          {query.get('view') === 'chat'
            ? <Chat />
            : <Page><PageHeader title="Reports" />{rows.map((i) => <p key={i}>Row {i}</p>)}</Page>}
        </div>
      </AppShell>
    </div>
  </AppHeaderProvider>,
);
