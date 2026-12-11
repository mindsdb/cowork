/* Test-only entry: Factory's shared parts and the workspace's pane bar, so
   Playwright can measure them (happy-dom has no layout). The default draws
   every part. `?view=bar` draws the real workspace in a pane `width` px wide
   (590 by default), open on an agent of a work item, with `query` as the
   last search, `split=1` for two panes and `switch=1` for the mode switch
   a collapsed side bar puts in the bar. The dark theme is the default,
   as the boards draw it; `?theme=light` draws the light one.
   body[data-ready] is set once the parts show. */
import React from 'react';
import { createRoot } from 'react-dom/client';
/* The global CSS loads before the parts' own, as CoworkApp loads it, so a
   part's rule wins over a shared one of the same weight (the workspace's
   26px Back over .icon-btn's 28px). */
import '../../src/renderer/cowork/styles/tailwind.css';
import '../../src/renderer/cowork/styles/globals.css';
import { Bar } from './bar';
import { Gallery } from './gallery';

const params = new URLSearchParams(location.search);
document.body.setAttribute('data-theme', params.get('theme') === 'light' ? 'light' : 'dark');
document.body.style.background = 'var(--surface)';

const page = params.get('view') === 'bar'
  ? <Bar width={Number(params.get('width') ?? 590)} query={params.get('query') ?? ''} split={params.get('split') === '1'}
    modeSwitch={params.get('switch') === '1'} />
  : <Gallery />;

createRoot(document.getElementById('root')!).render(page);
if (params.get('view') !== 'bar') requestAnimationFrame(() => document.body.setAttribute('data-ready', '1'));
