// Test-only entry: a header with a description beside an action, and the real
// Live Artifacts page, so Playwright can measure where the page description
// wraps (happy-dom has no layout). `?view=action` or `?view=artifacts`.
// `?view=trail` is a detail page under the real titlebar, long enough to scroll.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Page, PageHeader } from '../../src/renderer/cowork/components/collection';
import { Button } from '../../src/renderer/cowork/components/ui';
import AppTitlebar from '../../src/renderer/cowork/components/AppTitlebar';
import { AppHeaderProvider } from '../../src/renderer/cowork/components/appHeader';
import ArtifactsView from '../../src/renderer/cowork/views/ArtifactsView';
import { ToastProvider } from '../../src/renderer/cowork/components/ui/Toast';
import '../../src/renderer/cowork/styles/tailwind.css';
import '../../src/renderer/cowork/styles/globals.css';

document.body.setAttribute('data-theme', 'light');

const view = new URLSearchParams(location.search).get('view');

const page = view === 'artifacts'
  ? <ArtifactsView artifacts={[]} agentLabel="Anton" />
  : view === 'trail'
  ? (
    <AppHeaderProvider>
      <AppTitlebar />
      <Page>
        <PageHeader crumbs={[{ label: 'Reports' }]} title="Weekly digest" />
        <div style={{ height: 2000 }} />
      </Page>
    </AppHeaderProvider>
  )
  : (
    <Page>
      <PageHeader
        title="Reports"
        subtitle="Reports run while the app is open. If one was due while it was closed, the latest one from the last 7 days runs when it reopens."
        actions={<Button variant="primary">New report</Button>}
      />
    </Page>
  );

// The shell's <main>: a full-height flex column the view scrolls inside.
createRoot(document.getElementById('root')!).render(
  <ToastProvider>
    <main data-testid="main" style={{ height: '100vh', display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      {page}
    </main>
  </ToastProvider>,
);
