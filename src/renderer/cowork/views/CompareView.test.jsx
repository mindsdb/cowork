import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { hasWorkStarted, __resetWorkStartedForTests } from '../lib/documentWork';

const hostMock = vi.hoisted(() => ({
  isElectron: true,
  isWeb: false,
  isMac: () => false,
  getApiOrigin: () => 'http://localhost:1',
  openPath: vi.fn(),
  openExternal: vi.fn(),
}));
const deployment = vi.hoisted(() => ({ PLATFORM_UI: true }));
vi.mock('../../lib/deployment', () => deployment);

const accountUser = vi.hoisted(() => ({ current: { orgId: 'org-1', sub: 'u1' } }));
vi.mock('../hooks/useAccountUser', () => ({ useAccountUser: () => accountUser.current }));
vi.mock('../../platform/host', () => ({
  host: hostMock,
  getAccessToken: vi.fn(async () => null),
  isElectron: true,
}));

// Base UI pickers are not drivable in happy-dom; a native select stands in so
// the test exercises what the screen does with a pick, not the popup.
vi.mock('../components/ModelSelect.jsx', () => ({
  default: ({ value, onValueChange, options, modelEfforts, effort, onEffortChange, onOpenChange }) => (
    <span>
      <select aria-label="model" value={value} onFocus={() => onOpenChange?.(true)} onChange={(e) => onValueChange(e.target.value)}>
        <option value="">—</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      {modelEfforts && (
        <input aria-label="effort" value={effort || ''} onChange={(e) => onEffortChange(e.target.value)} />
      )}
    </span>
  ),
}));

vi.mock('../components/ui', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    Select: ({ value, onValueChange, options, ariaLabel, 'aria-label': label }) => (
      <select aria-label={ariaLabel || label} value={value} onChange={(e) => onValueChange(e.target.value)}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    ),
  };
});

const api = vi.hoisted(() => ({
  fetchComparisons: vi.fn(),
  fetchComparison: vi.fn(),
  fetchComparisonUsage: vi.fn(),
  createComparison: vi.fn(),
  deleteComparison: vi.fn(),
  recordComparisonVerdict: vi.fn(),
  continueComparisonSide: vi.fn(),
  fetchSession: vi.fn(),
  fetchInFlightStatus: vi.fn(),
  streamMessage: vi.fn(),
  tailInFlight: vi.fn(),
  cancelResponse: vi.fn(),
  uploadAttachments: vi.fn(),
}));

vi.mock('../api', async (importOriginal) => ({ ...(await importOriginal()), ...api }));

const analytics = vi.hoisted(() => ({
  trackCompareViewOpened: vi.fn(),
  trackComparisonStarted: vi.fn(),
  trackComparisonFollowUpSent: vi.fn(),
  trackComparisonVerdictRecorded: vi.fn(),
  trackComparisonContinued: vi.fn(),
  trackBillingOpened: vi.fn(),
}));
vi.mock('../lib/analytics', async (importOriginal) => ({ ...(await importOriginal()), ...analytics }));

import { useState } from 'react';
import CompareView, { SETTLE_REREAD_MS, filterComparisons, startComparison as beginComparison, useNewComparison } from './CompareView';
import { HubUsageContext } from '../lib/hubUsageContext';
import UsageBar from '../components/UsageBar';
import { resetUsageBarDismissForTests } from '../lib/usageBarDismiss';
import { deriveComposerWarning } from '../lib/usageWarnings';

const models = [{ id: 'kimi', name: 'Kimi' }, { id: 'qwen', name: 'Qwen' }];

const usage = (balance) => ({
  usage: {
    reachable: true,
    isBillingOwner: true,
    freeTokens: { percentRemaining: 80, limit: 100, used: 20, remaining: 80, resetsAt: '2099-09-11T12:00:00Z' },
    balance,
    autoTopUp: { enabled: false, status: 'ok' },
  },
  providerType: 'minds-cloud',
});
const EMPTY = { usd: 0, canConsume: false, hasToppedUp: true, alert: 'depleted' };
// A Plus plan. Its 5-hour window has room unless a test says how full it is.
const onPlus = (balance, percentUsed = 10) => {
  const value = usage(balance);
  const plan = {
    tier: 'plus', status: 'active', renewsAt: null, cancelAtPeriodEnd: false,
    windows: [{ window: '5h', percentUsed, resetsAt: '2099-09-11T12:00:00Z' }],
  };
  return { ...value, usage: { ...value.usage, plan } };
};
// Plus covers Kimi but not Qwen.
const PLUS_COVERAGE = { modelEnabled: {}, modelCoveredByTier: { kimi: 'plus', qwen: 'pro' } };
// Plus covers both picks.
const PLUS_COVERS_BOTH = { modelEnabled: {}, modelCoveredByTier: { kimi: 'plus', qwen: 'plus' } };
const LOW = { usd: 4.2, canConsume: true, hasToppedUp: true, alert: 'low' };
// The history as fetchComparisons answers: one page, or null on a server
// without comparisons.
const mockHistory = (comparisons, hasMore = false) => api.fetchComparisons.mockResolvedValue(
  comparisons === null ? null : { comparisons, hasMore },
);
const withUsage = (value, ui) => <HubUsageContext.Provider value={value}>{ui}</HubUsageContext.Provider>;
const projects = [{ id: 'p-real', name: 'reports', display_name: 'Reports' }];

// New task in Compare (ENG-5106), reduced to what starting a comparison
// needs: its box and files stand in for the composer's, around the real two
// pickers, credit notice and start, and the comparison then opens as App
// opens it.
function NewComparison({ modelMeta, projectId = null }) {
  const start = useNewComparison(true, { models, modelMeta });
  const [text, setText] = useState('');
  const [files, setFiles] = useState([]);
  const [opened, setOpened] = useState(null);
  if (opened) return <CompareView models={models} modelMeta={modelMeta} projects={projects} open={opened} />;
  const begin = async () => setOpened(await beginComparison({ text, files, sides: start.sides, projectId }));
  return (
    <div>
      <textarea aria-label="Task for both models" value={text} onChange={(e) => setText(e.target.value)} />
      <input type="file" multiple onChange={(e) => setFiles([...e.target.files])} />
      {start.pickers}
      {start.notice}
      <button type="button" disabled={!start.ready || !text.trim()} onClick={begin}>Start comparison</button>
    </div>
  );
}

function comparison(overrides = {}) {
  return {
    id: 'cmp-1',
    title: 'Build a dashboard',
    createdAt: '2026-09-23T10:00:00Z',
    verdict: null,
    verdicts: [],
    sides: [
      { label: 'a', model: 'kimi', reasoningEffort: null, projectId: 'p-a', conversationId: 'conv-a', turnCount: 0, continuedAt: null, continuedTurnCount: null },
      { label: 'b', model: 'qwen', reasoningEffort: 'xhigh', projectId: 'p-b', conversationId: 'conv-b', turnCount: 0, continuedAt: null, continuedTurnCount: null },
    ],
    ...overrides,
  };
}

function session(id, messages = []) {
  return { id, title: 't', status: 'idle', messages, projectName: `_comparison-${id}`, projectPath: `/p/${id}` };
}

const finishedTurn = (text) => [
  { role: 'user', content: text, created_at: '2026-09-23T10:00:00Z' },
  { role: 'assistant', content: `answer to ${text}`, created_at: '2026-09-23T10:00:30Z' },
];

// Streams stay open until a test ends them, so "still answering" is a state a
// test can hold.
const openStreams = {};
function holdStreams() {
  api.streamMessage.mockImplementation((conversationId, _text, callbacks) => {
    openStreams[conversationId] = callbacks;
    return { abort: vi.fn() };
  });
}

async function openDetail(cmp, sessions, hubUsage = null, modelMeta = undefined) {
  mockHistory([cmp]);
  api.fetchComparison.mockResolvedValue(cmp);
  api.fetchSession.mockImplementation(async (id) => sessions[id]);
  const view = render(withUsage(hubUsage, <CompareView models={models} modelMeta={modelMeta} projects={projects} />));
  openDetail.rerender = (next) => view.rerender(withUsage(next, <CompareView models={models} modelMeta={modelMeta} projects={projects} />));
  fireEvent.click(await screen.findByText(cmp.title));
  await screen.findAllByRole('region');
  await waitFor(() => expect(api.fetchSession).toHaveBeenCalledTimes(2));
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  for (const fn of Object.values(analytics)) fn.mockReset();
  hostMock.openExternal.mockReset();
  for (const key of Object.keys(openStreams)) delete openStreams[key];
  api.fetchInFlightStatus.mockResolvedValue({ in_flight: false });
  api.fetchComparisonUsage.mockResolvedValue(null);
  holdStreams();
  resetUsageBarDismissForTests();
});

describe('CompareView', () => {
  it('shows what each comparison cost in the history, as last read', async () => {
    const usage = (usd, partial = false) => ({ estimatedCostUsd: usd, tokens: 1000, partial });
    const priced = comparison({ id: 'c-priced', title: 'Priced' });
    priced.sides = priced.sides.map((side, i) => ({ ...side, usage: usage(i ? 0.5 : 0.04) }));
    const partial = comparison({ id: 'c-partial', title: 'Partial' });
    partial.sides = [{ ...partial.sides[0], usage: usage(0.2) }, partial.sides[1]];
    const unread = comparison({ id: 'c-unread', title: 'Unread' });
    mockHistory([priced, partial, unread]);
    render(<CompareView models={models} projects={projects} />);

    expect(await screen.findByLabelText('Estimated cost $0.54')).toBeTruthy();
    expect(screen.getByLabelText('Estimated cost $0.2+')).toBeTruthy();
    expect(screen.getByLabelText('Cost not read yet').textContent).toBe('—');
  });

  it('shows a comparison the plan covered as included in the history, and a covered side as $0 beside a priced one', async () => {
    const snapshot = (usd, includedCalls) => ({ estimatedCostUsd: usd, tokens: usd === null ? 0 : 1000, partial: false, includedCalls });
    const covered = comparison({ id: 'c-covered', title: 'Covered' });
    covered.sides = covered.sides.map((side) => ({ ...side, usage: snapshot(null, 2) }));
    const mixed = comparison({ id: 'c-mixed', title: 'Mixed' });
    mixed.sides = [{ ...mixed.sides[0], usage: snapshot(null, 2) }, { ...mixed.sides[1], usage: snapshot(0.42, 1) }];
    mockHistory([covered, mixed]);
    render(<CompareView models={models} projects={projects} />);

    const coveredRow = await screen.findByRole('button', { name: 'Open comparison: Covered' });
    expect(within(coveredRow).getByLabelText('Included in your plan').textContent).toBe('Included in your plan');
    expect(within(coveredRow).queryByText(/\$/)).toBeNull();
    const mixedRow = screen.getByRole('button', { name: 'Open comparison: Mixed' });
    expect(within(mixedRow).getByLabelText('Estimated cost $0.42').textContent).toBe('$0.42');
  });

  it('pages through older comparisons', async () => {
    mockHistory([comparison({ id: 'c1', title: 'Newest' })], true);
    render(<CompareView models={models} projects={projects} />);
    await screen.findByText('Newest');

    api.fetchComparisons.mockResolvedValueOnce({ comparisons: [comparison({ id: 'c2', title: 'Older' })], hasMore: false });
    fireEvent.click(screen.getByRole('button', { name: 'Show older comparisons' }));

    expect(await screen.findByText('Older')).toBeTruthy();
    expect(screen.getByText('Newest')).toBeTruthy();
    expect(api.fetchComparisons).toHaveBeenLastCalledWith({ offset: 1 });
    expect(screen.queryByRole('button', { name: 'Show older comparisons' })).toBeNull();
  });

  it('sends the person to New task while there is no history yet', async () => {
    mockHistory([]);
    const onNewComparison = vi.fn();
    render(<CompareView models={models} projects={projects} onNewComparison={onNewComparison} />);
    await screen.findByText('Compare two models');
    expect(screen.queryByLabelText('Task for both models')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: /New comparison/ })[0]);
    expect(onNewComparison).toHaveBeenCalledTimes(1);
  });

  it('protects work typed in the follow-up composer from organization landing', async () => {
    __resetWorkStartedForTests();
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    fireEvent.input(await screen.findByLabelText('Follow-up message'), { target: { value: 'Include shipping' } });
    expect(hasWorkStarted()).toBe(true);
  });

  // The card around a composer (border, radius, shadow, focus) is the shared
  // ComposerFrame's, as in chat; without it the box loses its outline.
  it('frames the follow-up box like the chat composer', async () => {
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    const followUp = await screen.findByRole('textbox', { name: 'Follow-up message' });
    expect(followUp.closest('.composer-frame')).toBeTruthy();
  });

  it('swaps the two sides', async () => {
    render(<NewComparison />);
    const [modelA, modelB] = screen.getAllByLabelText('model');
    fireEvent.change(modelA, { target: { value: 'kimi' } });
    fireEvent.change(modelB, { target: { value: 'qwen' } });
    fireEvent.click(screen.getByRole('button', { name: 'Swap sides' }));
    const [afterA, afterB] = screen.getAllByLabelText('model');
    expect([afterA.value, afterB.value]).toEqual(['qwen', 'kimi']);
  });

  it('counts a working side up live', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const started = new Date(Date.now() - 40_000).toISOString();
      api.fetchInFlightStatus.mockImplementation(async (id) => ({ in_flight: id === 'conv-a' }));
      api.tailInFlight.mockReturnValue({ abort: vi.fn() });
      await openDetail(comparison(), {
        'conv-a': session('conv-a', [{ role: 'user', content: 'p', created_at: started }]),
        'conv-b': session('conv-b', finishedTurn('p')),
      });
      const status = await screen.findByRole('status', { name: 'Side A status' });
      await waitFor(() => expect(status.textContent).toMatch(/Working · 4\ds$/));
      const seconds = () => Number(status.textContent.match(/(\d+)s$/)[1]);
      const before = seconds();
      await act(async () => { vi.advanceTimersByTime(3000); });
      expect(seconds()).toBeGreaterThanOrEqual(before + 3);
    } finally {
      vi.useRealTimers();
    }
  });

  // A self-hosted build under an operator's picker offers only the operator's
  // models, as the composer does; elsewhere the whole catalogue.
  it.each([
    ['without', null, ['kimi', 'qwen']],
    ['under', 'open', ['kimi']],
  ])("offers %s an operator's picker only the models it allows", async (_how, mode, offered) => {
    const meta = mode && Object.assign(document.createElement('meta'), { name: 'cowork-model-picker', content: mode });
    if (meta) document.head.append(meta);
    deployment.PLATFORM_UI = !mode;
    try {
      mockHistory([]);
      render(<NewComparison modelMeta={{ modelEnabled: { qwen: false } }} />);
      const [modelA] = await screen.findAllByLabelText('model');
      const values = [...modelA.querySelectorAll('option')].map((o) => o.value).filter(Boolean);
      expect(values).toEqual(offered);
    } finally {
      meta?.remove();
      deployment.PLATFORM_UI = true;
    }
  });

  it('re-checks model availability when a side picker opens', async () => {
    mockHistory([]);
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    render(<NewComparison modelMeta={{ modelEnabled: {}, onRefresh }} />);
    const [modelA] = await screen.findAllByLabelText('model');
    fireEvent.focus(modelA);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('will not start a comparison a side could not pay for', async () => {
    mockHistory([]);
    render(withUsage(usage(EMPTY), <NewComparison />));
    fireEvent.change(screen.getByLabelText('Task for both models'), { target: { value: 'go' } });
    const [modelA, modelB] = screen.getAllByLabelText('model');
    fireEvent.change(modelA, { target: { value: 'kimi' } });
    fireEvent.change(modelB, { target: { value: 'qwen' } });
    expect(screen.getByText('Balance empty')).toBeTruthy();
    // Both the card's send arrow and the button below it.
    expect(screen.getAllByRole('button', { name: 'Start comparison' }).map((b) => b.disabled)).toEqual([true]);
    expect(screen.getAllByRole('button', { name: /Add funds/ }).length).toBeGreaterThan(0);
    // The notice names the session's organization, so the console tops up this one (ENG-4333).
    fireEvent.click(screen.getAllByRole('button', { name: /Add funds/ })[0]);
    expect(new URL(hostMock.openExternal.mock.calls[0][0]).searchParams.get('organization')).toBe('org-1');
  });

  it('offers a Free personal-org owner the plan that covers the picks, beside Add funds, when a side cannot pay', async () => {
    mockHistory([]);
    accountUser.current = { orgId: 'org-1', sub: 'u1', orgIsPersonal: true };
    try {
      const value = usage(EMPTY);
      const spentFree = {
        ...value,
        usage: {
          ...value.usage,
          freeTokens: { percentRemaining: 0, limit: 100, used: 100, remaining: 0, resetsAt: '2099-09-11T12:00:00Z' },
          plan: { tier: 'free', status: 'active', renewsAt: null, cancelAtPeriodEnd: false, windows: [] },
        },
      };
      render(withUsage(spentFree, <NewComparison modelMeta={PLUS_COVERS_BOTH} />));
      const [modelA, modelB] = await screen.findAllByLabelText('model');
      fireEvent.change(modelA, { target: { value: 'kimi' } });
      fireEvent.change(modelB, { target: { value: 'qwen' } });
      expect(screen.getAllByRole('button', { name: 'Get Plus' }).length).toBeGreaterThan(0);
      expect(screen.getAllByRole('button', { name: /Add funds/ }).length).toBeGreaterThan(0);
    } finally {
      accountUser.current = { orgId: 'org-1', sub: 'u1' };
    }
  });

  it('starts two picks the Free tier covers on an empty wallet while the allowance has room', async () => {
    mockHistory([]);
    const freeCoversBoth = { modelEnabled: {}, modelCoveredByTier: { kimi: 'free', qwen: 'free' } };
    render(withUsage(usage(EMPTY), <NewComparison modelMeta={freeCoversBoth} />));
    fireEvent.change(screen.getByLabelText('Task for both models'), { target: { value: 'go' } });
    const [modelA, modelB] = screen.getAllByLabelText('model');
    fireEvent.change(modelA, { target: { value: 'kimi' } });
    fireEvent.change(modelB, { target: { value: 'qwen' } });
    expect(screen.queryByText('Balance empty')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Start comparison' }).map((b) => b.disabled)).toEqual([false]);
  });

  it('will not start a side only Plus covers on an empty wallet without a paid plan', async () => {
    mockHistory([]);
    const freeCoversOne = { modelEnabled: {}, modelCoveredByTier: { kimi: 'free', qwen: 'plus' } };
    render(withUsage(usage(EMPTY), <NewComparison modelMeta={freeCoversOne} />));
    fireEvent.change(screen.getByLabelText('Task for both models'), { target: { value: 'go' } });
    const [modelA, modelB] = screen.getAllByLabelText('model');
    fireEvent.change(modelA, { target: { value: 'kimi' } });
    fireEvent.change(modelB, { target: { value: 'qwen' } });
    expect(screen.getByText('Balance empty')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Start comparison' }).map((b) => b.disabled)).toEqual([true]);
  });

  it('on a plan, will not start a side the plan does not cover and the wallet cannot pay for', async () => {
    mockHistory([]);
    render(withUsage(onPlus(EMPTY), <NewComparison modelMeta={PLUS_COVERAGE} />));
    fireEvent.change(screen.getByLabelText('Task for both models'), { target: { value: 'go' } });
    const [modelA, modelB] = screen.getAllByLabelText('model');
    fireEvent.change(modelA, { target: { value: 'kimi' } });
    fireEvent.change(modelB, { target: { value: 'qwen' } });
    expect(screen.getByText('Balance empty')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Start comparison' }).map((b) => b.disabled)).toEqual([true]);
  });

  it('on a plan, starts two covered picks on an empty wallet while the window has room', async () => {
    mockHistory([]);
    render(withUsage(onPlus(EMPTY), <NewComparison modelMeta={PLUS_COVERS_BOTH} />));
    fireEvent.change(screen.getByLabelText('Task for both models'), { target: { value: 'go' } });
    const [modelA, modelB] = screen.getAllByLabelText('model');
    fireEvent.change(modelA, { target: { value: 'kimi' } });
    fireEvent.change(modelB, { target: { value: 'qwen' } });
    expect(screen.queryByText('Balance empty')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Start comparison' }).map((b) => b.disabled)).toEqual([false]);
  });

  it('with balance use off, the spent-window notice leads with Turn on balance use (ENG-4707)', async () => {
    mockHistory([]);
    const value = onPlus(EMPTY, 100);
    value.usage.plan.useBalanceBeyondPlan = false;
    render(withUsage(value, <NewComparison modelMeta={PLUS_COVERS_BOTH} />));
    const [modelA, modelB] = screen.getAllByLabelText('model');
    fireEvent.change(modelA, { target: { value: 'kimi' } });
    fireEvent.change(modelB, { target: { value: 'qwen' } });
    const [turnOn] = screen.getAllByRole('button', { name: 'Turn on balance use' });
    expect(turnOn.className).toMatch(/primary/);
    expect(screen.getAllByRole('button', { name: 'Add funds' })[0].className).not.toMatch(/primary/);
    fireEvent.click(turnOn);
    expect(analytics.trackBillingOpened).toHaveBeenCalledWith('balance_use_off');
  });

  it('on a plan, will not start covered picks once the window is used up and the wallet is empty', async () => {
    mockHistory([]);
    render(withUsage(onPlus(EMPTY, 100), <NewComparison modelMeta={PLUS_COVERS_BOTH} />));
    fireEvent.change(screen.getByLabelText('Task for both models'), { target: { value: 'go' } });
    const [modelA, modelB] = screen.getAllByLabelText('model');
    fireEvent.change(modelA, { target: { value: 'kimi' } });
    fireEvent.change(modelB, { target: { value: 'qwen' } });
    expect(screen.getByText(/Session limit used up/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Start comparison' }).map((b) => b.disabled)).toEqual([true]);
    // The notice is the only explanation for the disabled Start, so it has no close.
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
  });

  it('inside the mobile app, explains the blocked start without offering to add funds', async () => {
    hostMock.isMobileShell = true;
    try {
      mockHistory([]);
      render(withUsage(usage(EMPTY), <NewComparison />));
      fireEvent.change(screen.getByLabelText('Task for both models'), { target: { value: 'go' } });
      const [modelA, modelB] = screen.getAllByLabelText('model');
      fireEvent.change(modelA, { target: { value: 'kimi' } });
      fireEvent.change(modelB, { target: { value: 'qwen' } });
      expect(screen.queryByText('Balance empty')).toBeNull();
      expect(screen.getByText(/provider's usage limit was reached/i)).toBeTruthy();
      expect(screen.queryByRole('button', { name: /Add funds/ })).toBeNull();
      expect(document.body.textContent).not.toMatch(/add funds/i);
    } finally {
      hostMock.isMobileShell = false;
    }
  });

  it('inside the mobile app, a held follow-up offers no Add funds', async () => {
    hostMock.isMobileShell = true;
    try {
      const ranOut = [{ role: 'user', content: 'p', created_at: '2026-09-23T10:00:00Z' }, { role: 'error', code: 'token_limit', content: 'out' }];
      await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', ranOut) }, usage(EMPTY));
      const held = screen.getByRole('status', { name: 'Follow-up message' });
      expect(within(held).queryByRole('button', { name: 'Add funds' })).toBeNull();
      expect(held).toHaveTextContent('Stopped');
      expect(held.textContent).not.toMatch(/add funds/i);
    } finally {
      hostMock.isMobileShell = false;
    }
  });

  it('warns that a comparison spends about twice a task on a low balance, and still starts', async () => {
    mockHistory([]);
    render(withUsage(usage(LOW), <NewComparison />));
    fireEvent.change(screen.getByLabelText('Task for both models'), { target: { value: 'go' } });
    const [modelA, modelB] = screen.getAllByLabelText('model');
    fireEvent.change(modelA, { target: { value: 'kimi' } });
    fireEvent.change(modelB, { target: { value: 'qwen' } });
    expect(screen.getByText(/uses about twice the credits of one task/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Start comparison' }).map((b) => b.disabled)).toEqual([false]);
  });

  it('closes a low-balance warning, and the composer bar stays closed with it', async () => {
    mockHistory([]);
    const { unmount } = render(withUsage(usage(LOW), <NewComparison />));
    fireEvent.change(screen.getByLabelText('Task for both models'), { target: { value: 'go' } });
    const [modelA, modelB] = screen.getAllByLabelText('model');
    fireEvent.change(modelA, { target: { value: 'kimi' } });
    fireEvent.change(modelB, { target: { value: 'qwen' } });
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Balance running low')).toBeNull();
    unmount();
    const warning = deriveComposerWarning(usage(LOW).usage, { providerType: 'minds-cloud', model: 'kimi' });
    expect(warning.title).toBe('Balance running low');
    const { container } = render(<UsageBar warning={warning} />);
    expect(container.querySelector('[data-usage-notice]')).toBeNull();
  });

  it('offers no close on the notice that explains a disabled Start', async () => {
    mockHistory([]);
    render(withUsage(usage(EMPTY), <NewComparison />));
    fireEvent.change(screen.getByLabelText('Task for both models'), { target: { value: 'go' } });
    const [modelA, modelB] = screen.getAllByLabelText('model');
    fireEvent.change(modelA, { target: { value: 'kimi' } });
    fireEvent.change(modelB, { target: { value: 'qwen' } });
    expect(screen.getByText('Balance empty')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
  });

  it('holds follow-ups while a side is out of credits, and lets go once funds arrive', async () => {
    const ranOut = [{ role: 'user', content: 'p', created_at: '2026-09-23T10:00:00Z' }, { role: 'error', code: 'token_limit', content: 'out' }];
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', ranOut) }, usage(EMPTY));
    const held = screen.getByRole('status', { name: 'Follow-up message' });
    expect(within(held).getByText('Qwen stopped because the balance ran out. Add funds to keep comparing.')).toBeTruthy();
    fireEvent.click(within(held).getByRole('button', { name: 'Add funds' }));
    expect(hostMock.openExternal).toHaveBeenCalledTimes(1);
    // Names the session's organization, so the console tops up this one (ENG-4333).
    expect(new URL(hostMock.openExternal.mock.calls[0][0]).searchParams.get('organization')).toBe('org-1');
    expect(screen.getByRole('status', { name: 'Side B status' }).textContent).toMatch(/^Out of credits/);
    expect(screen.getByText("Qwen ran out of credits before finishing, so this turn can't be judged.")).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Which answer was better?' })).toBeNull();

    openDetail.rerender(usage({ usd: 25, canConsume: true, hasToppedUp: true, alert: '' }));
    expect(await screen.findByRole('textbox', { name: 'Follow-up message' })).toBeTruthy();
  });

  it('on a plan, reads a side the plan does not cover as out of credits and holds it', async () => {
    const notInTier = [{ role: 'user', content: 'p', created_at: '2026-09-23T10:00:00Z' }, { role: 'error', code: 'model_not_in_tier', content: 'not in plan' }];
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', notInTier) }, onPlus(EMPTY), PLUS_COVERAGE);
    const held = screen.getByRole('status', { name: 'Follow-up message' });
    expect(within(held).getByText('Qwen stopped because the balance ran out. Add funds to keep comparing.')).toBeTruthy();
    expect(screen.getByRole('status', { name: 'Side B status' }).textContent).toMatch(/^Out of credits/);
  });

  it('on a plan, holds a follow-up while the window is used up and the wallet is empty', async () => {
    const windowOut = [{ role: 'user', content: 'p', created_at: '2026-09-23T10:00:00Z' }, { role: 'error', code: 'window_allowance_exhausted', content: 'window used up' }];
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', windowOut) }, onPlus(EMPTY, 100), PLUS_COVERS_BOTH);
    const held = screen.getByRole('status', { name: 'Follow-up message' });
    expect(within(held).getByText('Qwen stopped because the balance ran out. Add funds to keep comparing.')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Follow-up message' })).toBeNull();
  });

  it('says when a working side has gone quiet, without stopping it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.fetchInFlightStatus.mockImplementation(async (id) => ({ in_flight: id === 'conv-a' }));
      let tail = null;
      api.tailInFlight.mockImplementation((_id, callbacks) => { tail = callbacks; return { abort: vi.fn() }; });
      await openDetail(comparison(), {
        'conv-a': session('conv-a', [{ role: 'user', content: 'p', created_at: new Date().toISOString() }]),
        'conv-b': session('conv-b', finishedTurn('p')),
      });
      const status = await screen.findByRole('status', { name: 'Side A status' });
      await waitFor(() => expect(tail).not.toBeNull());
      expect(status.textContent).not.toMatch(/no new activity/);
      await act(async () => { vi.advanceTimersByTime(125_000); });
      expect(status.textContent).toMatch(/no new activity for 2m \ds$/);
      expect(api.cancelResponse).not.toHaveBeenCalled();
      // Any new event restarts the quiet clock.
      await act(async () => { tail.onEvent({ type: 'response.in_progress', thought_role: 'thought.progress' }); });
      await act(async () => { vi.advanceTimersByTime(2000); });
      expect(status.textContent).not.toMatch(/no new activity/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says an update is needed when the server has no comparisons API', async () => {
    mockHistory(null);
    render(<CompareView models={models} projects={projects} />);
    expect(await screen.findByText('Update needed')).toBeTruthy();
    expect(screen.getByText(/Restart the app to update it/)).toBeTruthy();
  });

  it('does not tell a web user to restart a server they do not run', async () => {
    hostMock.isWeb = true;
    try {
      mockHistory(null);
      render(<CompareView models={models} projects={projects} />);
      expect(await screen.findByText('Update needed')).toBeTruthy();
      expect(screen.queryByText(/Restart the app/)).toBeNull();
      expect(screen.getByText(/once it's updated/)).toBeTruthy();
    } finally {
      hostMock.isWeb = false;
    }
  });

  it('lists past comparisons under column headers, with the verdict named by model', async () => {
    mockHistory([
      comparison({ verdict: 'b', sides: comparison().sides.map((s) => ({ ...s, turnCount: 3 })) }),
      comparison({ id: 'cmp-2', title: 'Second task', sides: [
        { ...comparison().sides[0], turnCount: 3 },
        { ...comparison().sides[1], turnCount: 2 },
      ] }),
    ]);
    render(<CompareView models={models} projects={projects} />);
    const row = await screen.findByRole('button', { name: 'Open comparison: Build a dashboard' });
    for (const heading of ['Prompt', 'Models', 'Turns', 'Winner', 'Started']) {
      expect(screen.getByText(heading)).toBeTruthy();
    }
    expect(within(row).getByText('Kimi')).toBeTruthy();
    expect(within(row).getByText('3')).toBeTruthy();
    // A follow-up went to one side only: both counts, each named in the tooltip.
    const uneven = within(screen.getByRole('button', { name: 'Open comparison: Second task' })).getByText('3 / 2');
    expect(uneven.getAttribute('title')).toBe('Kimi: 3 turns · Qwen: 2 turns');
    // The winner is named by model alone; no winner yet is a quiet dash.
    expect(within(row).getAllByText('Qwen')).toHaveLength(2);
    expect(within(row).queryByText(/preferred/)).toBeNull();
    expect(within(screen.getByRole('button', { name: 'Open comparison: Second task' })).getByLabelText('No winner yet')).toBeTruthy();
    // Few comparisons: no search box yet.
    expect(screen.queryByPlaceholderText('Search prompts and models')).toBeNull();
  });

  describe('history at a given width', () => {
    // happy-dom has no layout: the observer reports the width the test sets.
    function atWidth(width) {
      vi.stubGlobal('ResizeObserver', class {
        constructor(cb) { this.cb = cb; }
        observe(el) { this.cb([{ target: el, contentRect: { width } }]); }
        disconnect() {}
      });
    }
    afterEach(() => vi.unstubAllGlobals());

    function history() {
      mockHistory([comparison({ verdict: 'b', sides: [
        { ...comparison().sides[0], turnCount: 3 },
        { ...comparison().sides[1], turnCount: 2 },
      ] })]);
      render(<CompareView models={models} projects={projects} />);
      return screen.findByRole('button', { name: 'Open comparison: Build a dashboard' });
    }

    it('stacks each comparison on a phone, with the prompt, both models and labelled figures', async () => {
      atWidth(334);
      const row = await history();
      // No columns to squeeze: the header row is gone and the row is not a grid.
      expect(screen.queryByText('Prompt')).toBeNull();
      expect(screen.queryByText('Models')).toBeNull();
      expect(row.style.gridTemplateColumns).toBe('');
      expect(within(row).getByText('Build a dashboard')).toBeTruthy();
      expect(within(row).getByText('Kimi')).toBeTruthy();
      // Qwen once as a model, once as the winner.
      expect(within(row).getAllByText('Qwen')).toHaveLength(2);
      // Without headers, each figure carries its own label.
      expect(within(row).getByText('Turns')).toBeTruthy();
      expect(within(row).getByText('3 / 2')).toBeTruthy();
      expect(within(row).getByText('Winner')).toBeTruthy();
    });

    it('shows a read cost on the card, and leaves an unread one out', async () => {
      atWidth(334);
      const priced = comparison({ id: 'c-priced', title: 'Priced' });
      priced.sides = priced.sides.map((side, i) => ({ ...side, usage: { estimatedCostUsd: i ? 0.5 : 0.04, tokens: 1000, partial: false } }));
      mockHistory([priced, comparison({ id: 'c-unread', title: 'Unread', verdict: 'a' })]);
      render(<CompareView models={models} projects={projects} />);
      const pricedRow = await screen.findByRole('button', { name: 'Open comparison: Priced' });
      expect(within(pricedRow).getByLabelText('Estimated cost $0.54').textContent).toBe('$0.54');
      const unreadRow = screen.getByRole('button', { name: 'Open comparison: Unread' });
      // With no column above it, a bare dash would read as a separator.
      expect(within(unreadRow).queryByLabelText('Cost not read yet')).toBeNull();
      expect(within(unreadRow).queryByText('—')).toBeNull();
    });

    it('says on the card that the plan covered a comparison whose sides it covered whole', async () => {
      atWidth(334);
      const covered = comparison({ id: 'c-covered', title: 'Covered' });
      covered.sides = covered.sides.map((side) => ({ ...side, usage: { estimatedCostUsd: null, tokens: 0, partial: false, includedCalls: 2 } }));
      mockHistory([covered]);
      render(<CompareView models={models} projects={projects} />);
      const row = await screen.findByRole('button', { name: 'Open comparison: Covered' });
      expect(row.style.gridTemplateColumns).toBe('');
      expect(within(row).getByLabelText('Included in your plan').textContent).toBe('Included in your plan');
      expect(within(row).queryByText(/\$/)).toBeNull();
    });

    it('keeps the table with its column headers when there is room', async () => {
      atWidth(1000);
      const row = await history();
      for (const heading of ['Prompt', 'Models', 'Turns', 'Winner', 'Started']) {
        expect(screen.getByText(heading)).toBeTruthy();
      }
      expect(row.style.gridTemplateColumns).toMatch(/^minmax/);
    });
  });

  it("shows each model's own logo, not the generic mark", async () => {
    mockHistory([comparison({ sides: [
      { ...comparison().sides[0], model: 'claude-sonnet-5' },
      { ...comparison().sides[1], model: 'gpt-6-terra' },
    ] })]);
    const { container } = render(<CompareView models={[{ id: 'claude-sonnet-5', name: 'Claude Sonnet 5' }, { id: 'gpt-6-terra', name: 'GPT 6 Terra' }]} projects={projects} />);
    await screen.findByText('Claude Sonnet 5');
    const icons = [...container.querySelectorAll('[role="button"] svg')];
    expect(icons.length).toBeGreaterThanOrEqual(2);
    // The neutral fallback is an outlined circle; a real logo is a path.
    for (const svg of icons.slice(0, 2)) {
      expect(svg.querySelector('path')).not.toBeNull();
      expect(svg.querySelector('circle')).toBeNull();
    }
  });

  it('falls back to the generic mark for a model with no logo', async () => {
    mockHistory([comparison({ sides: [
      { ...comparison().sides[0], model: 'house-model-x' },
      comparison().sides[1],
    ] })]);
    const { container } = render(<CompareView models={[{ id: 'house-model-x', name: 'House Model X' }, ...models]} projects={projects} />);
    await screen.findByText('House Model X');
    expect(container.querySelector('[role="button"] svg circle')).not.toBeNull();
  });

  it('adds search once there are more comparisons than fit at a glance', async () => {
    const many = Array.from({ length: 11 }, (_, i) => comparison({ id: `c${i}`, title: `Task ${i}` }));
    many[3] = comparison({ id: 'c3', title: 'Quarterly revenue dashboard' });
    mockHistory(many);
    render(<CompareView models={models} projects={projects} />);
    fireEvent.change(await screen.findByPlaceholderText('Search prompts and models'), { target: { value: 'revenue' } });
    expect(screen.getByRole('button', { name: 'Open comparison: Quarterly revenue dashboard' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open comparison: Task 0' })).toBeNull();
  });

  it('starts a comparison from New task and sends the prompt to both sides on their own settings', async () => {
    mockHistory([]);
    api.createComparison.mockResolvedValue(comparison());
    api.fetchComparison.mockResolvedValue(comparison());
    api.fetchSession.mockImplementation(async (id) => session(id));
    render(<NewComparison projectId="p-real" />);

    const start = screen.getByText('Start comparison');
    expect(start.closest('button').disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Task for both models'), { target: { value: 'Build a dashboard\nfrom sales' } });
    expect(start.closest('button').disabled).toBe(true);
    const [modelA, modelB] = screen.getAllByLabelText('model');
    // An effort belongs to the model it was picked for: changing the model drops it.
    fireEvent.change(modelA, { target: { value: 'qwen' } });
    fireEvent.change(screen.getAllByLabelText('effort')[0], { target: { value: 'xhigh' } });
    fireEvent.change(modelA, { target: { value: 'kimi' } });
    fireEvent.change(modelB, { target: { value: 'qwen' } });
    fireEvent.change(screen.getAllByLabelText('effort')[1], { target: { value: 'xhigh' } });
    expect(start.closest('button').disabled).toBe(false);
    fireEvent.click(start);

    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledTimes(2));
    expect(api.createComparison).toHaveBeenCalledWith({
      title: 'Build a dashboard',
      sides: [{ model: 'kimi', reasoningEffort: null }, { model: 'qwen', reasoningEffort: 'xhigh' }],
      sourceProjectId: 'p-real',
    });
    const calls = Object.fromEntries(api.streamMessage.mock.calls.map(([id, text, opts]) => [id, { text, opts }]));
    expect(calls['conv-a'].text).toBe('Build a dashboard\nfrom sales');
    expect(calls['conv-a'].opts).toMatchObject({ model: 'kimi', projectId: 'p-a' });
    expect(calls['conv-a'].opts.reasoningEffort).toBeUndefined();
    expect(calls['conv-b'].opts).toMatchObject({ model: 'qwen', projectId: 'p-b', reasoningEffort: 'xhigh' });
  });

  async function startComparison({ files = [] } = {}) {
    render(<NewComparison />);
    fireEvent.change(screen.getByLabelText('Task for both models'), { target: { value: 'go' } });
    const [modelA, modelB] = screen.getAllByLabelText('model');
    fireEvent.change(modelA, { target: { value: 'kimi' } });
    fireEvent.change(modelB, { target: { value: 'qwen' } });
    if (files.length) {
      const input = document.querySelector('input[type="file"]');
      fireEvent.change(input, { target: { files } });
    }
    fireEvent.click(screen.getByText('Start comparison'));
  }

  it('says when a side could not load, and sends the task once it does', async () => {
    mockHistory([]);
    api.createComparison.mockResolvedValue(comparison());
    api.fetchComparison.mockResolvedValue(comparison());
    let failB = true;
    api.fetchSession.mockImplementation(async (id) => (id === 'conv-b' && failB ? null : session(id)));
    await startComparison();

    const paneB = await screen.findByRole('region', { name: 'Side B' });
    expect(await within(paneB).findByText("Couldn't load this side.")).toBeTruthy();
    // Neither side starts while one of them is missing.
    expect(api.streamMessage).not.toHaveBeenCalled();

    failB = false;
    fireEvent.click(within(paneB).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledTimes(2));
    expect(api.streamMessage.mock.calls.map((c) => c[0]).sort()).toEqual(['conv-a', 'conv-b']);
  });

  it('takes no follow-up while a side has not loaded', async () => {
    mockHistory([]);
    api.createComparison.mockResolvedValue(comparison());
    api.fetchComparison.mockResolvedValue(comparison());
    api.fetchSession.mockImplementation(async (id) => (id === 'conv-b' ? null : session(id)));
    await startComparison();

    const paneB = await screen.findByRole('region', { name: 'Side B' });
    await within(paneB).findByText("Couldn't load this side.");
    expect(screen.getByText("A side couldn't load. Retry it above before following up.")).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Follow-up message' })).toBeNull();
  });

  it('takes no follow-up until it knows whether a reopened side is still running', async () => {
    let answerB;
    api.fetchInFlightStatus.mockImplementation((id) => (id === 'conv-b'
      ? new Promise((resolve) => { answerB = resolve; })
      : Promise.resolve({ in_flight: false })));
    api.tailInFlight.mockReturnValue({ abort: vi.fn() });
    mockHistory([comparison()]);
    api.fetchComparison.mockResolvedValue(comparison());
    api.fetchSession.mockImplementation(async (id) => session(id, finishedTurn('p')));
    render(<CompareView models={models} projects={projects} />);
    fireEvent.click(await screen.findByText('Build a dashboard'));
    await waitFor(() => expect(api.fetchSession).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(answerB).toBeDefined());

    // Both histories are in, but B's in-flight check has not answered.
    expect(screen.getByText('You can follow up once both models have loaded.')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Follow-up message' })).toBeNull();

    await act(async () => { answerB({ in_flight: true }); });
    // B turned out to be mid-turn: a message to both would be dropped on B's side.
    expect(await screen.findByText('Qwen is still working. Send to Kimi only, or wait.')).toBeTruthy();
    expect(api.streamMessage).not.toHaveBeenCalled();
  });

  it('keeps the composer closed when a side cannot be checked, and checks again on request', async () => {
    api.fetchInFlightStatus.mockImplementation((id) => (id === 'conv-b'
      ? Promise.reject(new Error('timed out'))
      : Promise.resolve({ in_flight: false })));
    api.tailInFlight.mockReturnValue({ abort: vi.fn() });
    mockHistory([comparison()]);
    api.fetchComparison.mockResolvedValue(comparison());
    api.fetchSession.mockImplementation(async (id) => session(id, finishedTurn('p')));
    render(<CompareView models={models} projects={projects} />);
    fireEvent.click(await screen.findByText('Build a dashboard'));

    // Not knowing is not the same as idle: nothing goes to both on a guess.
    expect(await screen.findByText("Couldn't check whether a side is still working.")).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Follow-up message' })).toBeNull();

    api.fetchInFlightStatus.mockResolvedValue({ in_flight: true });
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));

    expect(await screen.findByText('Qwen is still working. Send to Kimi only, or wait.')).toBeTruthy();
    expect(api.tailInFlight).toHaveBeenCalledWith('conv-b', expect.anything());
  });

  it('takes no follow-up after a dropped stream whose side cannot be checked', async () => {
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    fireEvent.change(screen.getByLabelText('Follow-up message'), { target: { value: 'more' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledTimes(2));
    act(() => openStreams['conv-a'].onDone());
    api.fetchInFlightStatus.mockRejectedValue(new Error('timed out'));

    act(() => openStreams['conv-b'].onError('The connection was reset.', { code: 'stream_error' }));

    expect(await screen.findByText("Couldn't check whether a side is still working.")).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Follow-up message' })).toBeNull();
  });

  it('takes no follow-up after a refusal whose side cannot be checked', async () => {
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    fireEvent.change(screen.getByLabelText('Follow-up message'), { target: { value: 'more' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledTimes(2));
    api.fetchInFlightStatus.mockRejectedValue(new Error('timed out'));

    act(() => openStreams['conv-b'].onError('A turn is already running.', { code: 'turn_in_progress' }));
    act(() => openStreams['conv-a'].onDone());

    // The refusal proved B is running: not knowing more is not a reason to send again.
    expect(await screen.findByText("Couldn't check whether a side is still working.")).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Follow-up message' })).toBeNull();
  });

  it('reads no cost for a refused side while it checks what that side is running', async () => {
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    fireEvent.change(screen.getByLabelText('Follow-up message'), { target: { value: 'more' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledTimes(2));
    let answerB;
    api.fetchInFlightStatus.mockImplementation((id) => (id === 'conv-b'
      ? new Promise((resolve) => { answerB = resolve; })
      : Promise.resolve({ in_flight: false })));
    api.tailInFlight.mockReturnValue({ abort: vi.fn() });
    const reads = api.fetchComparisonUsage.mock.calls.length;

    act(() => openStreams['conv-b'].onError('A turn is already running.', { code: 'turn_in_progress' }));
    await waitFor(() => expect(answerB).toBeTypeOf('function'));

    // B is still running a turn: nothing about it has finished.
    expect(api.fetchComparisonUsage.mock.calls.length).toBe(reads);
    await act(async () => { answerB({ in_flight: true }); });
    expect(api.fetchComparisonUsage.mock.calls.length).toBe(reads);
    expect(api.tailInFlight).toHaveBeenCalledWith('conv-b', expect.anything());
  });

  it('reads no cost for a side whose state is unknown, and reads it once a check finds it idle', async () => {
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    fireEvent.change(screen.getByLabelText('Follow-up message'), { target: { value: 'more' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledTimes(2));
    act(() => openStreams['conv-a'].onDone());
    await waitFor(() => expect(api.fetchComparisonUsage).toHaveBeenCalled());
    api.fetchInFlightStatus.mockRejectedValue(new Error('timed out'));
    const reads = api.fetchComparisonUsage.mock.calls.length;

    act(() => openStreams['conv-b'].onError('The connection was reset.', { code: 'stream_error' }));
    await screen.findByText("Couldn't check whether a side is still working.");
    // A read, if one is coming, follows the render that shows the notice.
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });
    expect(api.fetchComparisonUsage.mock.calls.length).toBe(reads);

    api.fetchInFlightStatus.mockResolvedValue({ in_flight: false });
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(api.fetchComparisonUsage.mock.calls.length).toBeGreaterThan(reads));
  });

  it('runs one check at a time from Check again', async () => {
    let answer;
    api.fetchInFlightStatus.mockImplementation((id) => (id === 'conv-b'
      ? Promise.reject(new Error('timed out'))
      : Promise.resolve({ in_flight: false })));
    mockHistory([comparison()]);
    api.fetchComparison.mockResolvedValue(comparison());
    api.fetchSession.mockImplementation(async (id) => session(id, finishedTurn('p')));
    render(<CompareView models={models} projects={projects} />);
    fireEvent.click(await screen.findByText('Build a dashboard'));
    const check = await screen.findByRole('button', { name: 'Check again' });

    api.fetchInFlightStatus.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const before = api.fetchInFlightStatus.mock.calls.length;
    fireEvent.click(check);
    const busy = await screen.findByRole('button', { name: 'Checking…' });
    expect(busy.disabled).toBe(true);
    fireEvent.click(busy);
    expect(api.fetchInFlightStatus.mock.calls.length).toBe(before + 1);

    await act(async () => { answer({ in_flight: false }); });
    expect(await screen.findByRole('textbox', { name: 'Follow-up message' })).toBeTruthy();
  });

  it('says when a running side refuses a follow-up, and hands the text back', async () => {
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    fireEvent.change(screen.getByLabelText('Follow-up message'), { target: { value: 'more' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledTimes(2));

    api.fetchInFlightStatus.mockImplementation(async (id) => ({ in_flight: id === 'conv-b' }));
    api.tailInFlight.mockImplementation((_id, callbacks) => { openStreams.tailB = callbacks; return { abort: vi.fn() }; });
    act(() => openStreams['conv-b'].onError('A turn is already running.', { code: 'turn_in_progress' }));

    const paneB = screen.getByRole('region', { name: 'Side B' });
    // B follows the turn it was already running, and still says why.
    await waitFor(() => expect(api.tailInFlight).toHaveBeenCalledWith('conv-b', expect.anything()));
    expect(await within(paneB).findByText(/didn't get your message/)).toBeTruthy();
    expect(within(paneB).getByRole('status', { name: 'Side B status' }).textContent).toMatch(/Working/);
    act(() => openStreams['conv-a'].onDone());
    act(() => openStreams.tailB.onDone());
    expect((await screen.findByRole('textbox', { name: 'Follow-up message' })).value).toBe('more');
  });

  it('still takes a follow-up for the other side when a continued side cannot load', async () => {
    const cmp = comparison({
      sides: comparison().sides.map((side) => (side.label === 'a'
        ? { ...side, continuedAt: '2026-09-30T10:00:00Z', continuedTurnCount: 1, continuedProjectId: 'p-real' }
        : side)),
    });
    mockHistory([cmp]);
    api.fetchComparison.mockResolvedValue(cmp);
    api.fetchSession.mockImplementation(async (id) => (id === 'conv-a' ? null : session(id, finishedTurn('p'))));
    render(<CompareView models={models} projects={projects} />);
    fireEvent.click(await screen.findByText(cmp.title));
    await waitFor(() => expect(api.fetchSession).toHaveBeenCalledTimes(2));

    expect(await screen.findByText('Kimi was continued as a task. Send to Qwen only.')).toBeTruthy();
  });

  // A question that timed out on a side's last turn can be answered from its
  // pane only where the composer would send to that side: never on a continued
  // side, where the pick would go nowhere and leave the card stuck.
  it("answers a side's timed-out question from its pane only while that side takes messages", async () => {
    const asked = (id) => [
      { role: 'user', content: 'p', created_at: '2026-09-23T10:00:00Z' },
      {
        role: 'assistant',
        content: 'which database?',
        created_at: '2026-09-23T10:00:30Z',
        startedAt: 1,
        steps: [{
          id: `question-${id}`,
          label: 'Question for you',
          badge: 'AskUser',
          icon: 'question',
          status: 'completed',
          startedAt: 1,
          completedAt: 2,
          data: {
            question_id: `ask:${id}`,
            prompt: 'Which one?',
            options: [{ value: 'pg', label: `Postgres ${id}`, detail: '' }],
            select: 'one',
            allow_custom: true,
            timeout_s: 300,
            answer: { status: 'timeout', values: [], text: '' },
          },
          output: null,
          result: null,
          _questionKey: `ask:${id}`,
          _isScratchpad: false,
          _scratchpadTabId: null,
        }],
      },
    ];
    const cmp = comparison({
      sides: comparison().sides.map((side) => (side.label === 'a'
        ? { ...side, turnCount: 1, continuedAt: '2026-09-30T10:00:00Z', continuedTurnCount: 1, continuedProjectId: 'p-real' }
        : { ...side, turnCount: 1 })),
    });
    await openDetail(cmp, { 'conv-a': session('conv-a', asked('a')), 'conv-b': session('conv-b', asked('b')) });

    const optionB = await screen.findByRole('button', { name: /Postgres b/ });
    // The side that takes no messages keeps the question as one settled line.
    expect(screen.queryByRole('button', { name: /Postgres a/ })).toBeNull();
    expect(optionB.disabled).toBe(false);
    fireEvent.click(optionB);
    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledTimes(1));
    expect(api.streamMessage.mock.calls[0][0]).toBe('conv-b');
  });

  it('takes no follow-up until the task has gone out to both sides, so it cannot overtake it', async () => {
    mockHistory([]);
    api.createComparison.mockResolvedValue(comparison());
    api.fetchComparison.mockResolvedValue(comparison());
    api.fetchSession.mockImplementation(async (id) => session(id));
    let finishUpload;
    api.uploadAttachments.mockImplementation(() => new Promise((resolve) => { finishUpload = resolve; }));
    const file = new File(['a,b'], 'sales.csv', { type: 'text/csv' });
    await startComparison({ files: [file] });

    expect(await screen.findByText('Sending the task to both models…')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Follow-up message' })).toBeNull();

    api.uploadAttachments.mockResolvedValue([{ id: 'att-b' }]);
    await act(async () => { finishUpload([{ id: 'att-a' }]); });
    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledTimes(2));
    // The first thing either side was sent is the task itself.
    expect(api.streamMessage.mock.calls.every((c) => c[1] !== 'more')).toBe(true);
  });

  it('sends nothing when a file cannot be attached for one side, and offers to try again', async () => {
    mockHistory([]);
    api.createComparison.mockResolvedValue(comparison());
    api.fetchComparison.mockResolvedValue(comparison());
    api.fetchSession.mockImplementation(async (id) => session(id));
    const file = new File(['a,b'], 'sales.csv', { type: 'text/csv' });
    api.uploadAttachments
      .mockResolvedValueOnce([{ id: 'att-a' }])
      .mockRejectedValueOnce(new Error('Upload failed'))
      .mockResolvedValue([{ id: 'att-ok' }]);
    await startComparison({ files: [file] });

    expect(await screen.findByText(/The task wasn't sent to either model\. Upload failed/)).toBeTruthy();
    // Side A must not have started alone.
    expect(api.streamMessage).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledTimes(2));
    expect(api.streamMessage.mock.calls.map((c) => c[2].attachmentIds)).toEqual([['att-ok'], ['att-ok']]);
  });

  it.each([
    ['interrupted', 'The response was interrupted before it finished. Please try again.'],
    ['stream_error', 'The connection was reset.'],
  ])('re-attaches a side whose stream dropped (%s) to a turn still running, still working and without reading its cost', async (code, message) => {
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    fireEvent.change(screen.getByLabelText('Follow-up message'), { target: { value: 'next' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledTimes(2));
    api.fetchInFlightStatus.mockResolvedValue({ in_flight: true });
    api.tailInFlight.mockImplementation((_id, callbacks) => { openStreams.tail = callbacks; return { abort: vi.fn() }; });
    const costReads = api.fetchComparisonUsage.mock.calls.length;

    act(() => openStreams['conv-a'].onError(message, { code }));

    await waitFor(() => expect(api.tailInFlight).toHaveBeenCalledWith('conv-a', expect.anything()));
    const paneA = screen.getByRole('region', { name: 'Side A' });
    expect(within(paneA).queryByText(message)).toBeNull();
    expect(within(paneA).getByRole('status', { name: 'Side A status' }).textContent).toMatch(/Working/);
    expect(api.fetchComparisonUsage.mock.calls.length).toBe(costReads);
  });

  it.each([
    ['interrupted', 'The response was interrupted before it finished. Please try again.'],
    ['stream_error', 'The connection was reset.'],
  ])('says when a side\'s stream dropped (%s) and its turn is no longer running', async (code, message) => {
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    fireEvent.change(screen.getByLabelText('Follow-up message'), { target: { value: 'next' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledTimes(2));
    api.fetchInFlightStatus.mockResolvedValue({ in_flight: false });

    act(() => openStreams['conv-a'].onError(message, { code }));

    const paneA = screen.getByRole('region', { name: 'Side A' });
    expect(await within(paneA).findByText(message)).toBeTruthy();
    expect(api.tailInFlight).not.toHaveBeenCalled();
  });

  it('re-attaches again when the re-attached stream itself drops', async () => {
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    fireEvent.change(screen.getByLabelText('Follow-up message'), { target: { value: 'next' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledTimes(2));
    api.fetchInFlightStatus.mockResolvedValue({ in_flight: true });
    const tails = [];
    api.tailInFlight.mockImplementation((_id, callbacks) => { tails.push(callbacks); return { abort: vi.fn() }; });

    act(() => openStreams['conv-a'].onError('The connection was reset.', { code: 'stream_error' }));
    await waitFor(() => expect(tails).toHaveLength(1));
    // How a tail reports its own connection dropping.
    act(() => tails[0].onError('Failed to fetch', { code: 'reconnect_error' }));

    await waitFor(() => expect(tails).toHaveLength(2));
  });

  it('stops re-attaching to a side whose stream keeps dropping', async () => {
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    fireEvent.change(screen.getByLabelText('Follow-up message'), { target: { value: 'next' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledTimes(2));
    api.fetchInFlightStatus.mockResolvedValue({ in_flight: true });
    const tails = [];
    api.tailInFlight.mockImplementation((_id, callbacks) => { tails.push(callbacks); return { abort: vi.fn() }; });
    const drop = (callbacks) => act(() => callbacks.onError('The response was interrupted before it finished. Please try again.', { code: 'interrupted' }));

    drop(openStreams['conv-a']);
    await waitFor(() => expect(tails).toHaveLength(1));
    drop(tails[0]);
    await waitFor(() => expect(tails).toHaveLength(2));
    drop(tails[1]);
    await new Promise((r) => setTimeout(r, 50));
    expect(tails).toHaveLength(2);
  });

  // A stream that stalls, or keeps dropping until the re-attaches run out,
  // leaves its turn's state unknown. If the other side's finishing reopened the
  // box, a message for both would reach only that side.
  it.each([
    ['stalled', async (openB) => {
      act(() => openB.onError('The response stopped arriving.', { code: 'stalled' }));
    }],
    ['out of re-attaches', async (openB, tails) => {
      const drop = (callbacks) => act(() => callbacks.onError('The connection was reset.', { code: 'stream_error' }));
      drop(openB);
      await waitFor(() => expect(tails).toHaveLength(1));
      drop(tails[0]);
      await waitFor(() => expect(tails).toHaveLength(2));
      drop(tails[1]);
    }],
  ])('keeps the box closed after a side\'s stream is lost (%s) until a check says it stopped', async (_case, lose) => {
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    fireEvent.change(screen.getByLabelText('Follow-up message'), { target: { value: 'next' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledTimes(2));
    api.fetchInFlightStatus.mockResolvedValue({ in_flight: true });
    const tails = [];
    api.tailInFlight.mockImplementation((_id, callbacks) => { tails.push(callbacks); return { abort: vi.fn() }; });

    await lose(openStreams['conv-b'], tails);
    act(() => openStreams['conv-a'].onDone());
    await new Promise((r) => setTimeout(r, 50));

    expect(screen.queryByRole('textbox', { name: 'Follow-up message' })).toBeNull();
    // Once a check finds B's turn over, the box opens again.
    api.fetchInFlightStatus.mockResolvedValue({ in_flight: false });
    fireEvent.click(await screen.findByRole('button', { name: 'Check again' }));
    expect(await screen.findByRole('textbox', { name: 'Follow-up message' })).toBeTruthy();
  });

  it('does not attach a second stream to a side that has already started', async () => {
    mockHistory([]);
    api.createComparison.mockResolvedValue(comparison());
    api.fetchComparison.mockResolvedValue(comparison());
    api.fetchSession.mockImplementation(async (id) => session(id));
    // The running-turn check for B answers only after the first message went out.
    let answerB;
    api.fetchInFlightStatus.mockImplementation((id) => (id === 'conv-b'
      ? new Promise((resolve) => { answerB = resolve; })
      : Promise.resolve({ in_flight: false })));
    await startComparison();
    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(answerB).toBeTypeOf('function'));
    await act(async () => { answerB({ in_flight: true }); });
    expect(api.tailInFlight).not.toHaveBeenCalled();
  });

  it('sends the first prompt only once', async () => {
    mockHistory([]);
    api.createComparison.mockResolvedValue(comparison({ id: 'cmp-once' }));
    api.fetchComparison.mockResolvedValue(comparison({ id: 'cmp-once' }));
    api.fetchSession.mockImplementation(async (id) => session(id));
    render(<NewComparison />);
    fireEvent.change(screen.getByLabelText('Task for both models'), { target: { value: 'go' } });
    const [modelA, modelB] = screen.getAllByLabelText('model');
    fireEvent.change(modelA, { target: { value: 'kimi' } });
    fireEvent.change(modelB, { target: { value: 'qwen' } });
    fireEvent.click(screen.getByText('Start comparison'));
    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledTimes(2));
    act(() => openStreams['conv-a'].onDone());
    await waitFor(() => expect(api.fetchSession.mock.calls.length).toBeGreaterThan(2));
    expect(api.streamMessage).toHaveBeenCalledTimes(2);
  });

  const target = async (name) => {
    const picker = screen.getByRole('combobox', { name: 'Send to' });
    const option = within(picker).getByRole('option', { name });
    fireEvent.change(picker, { target: { value: option.value } });
  };

  it('picks the target by model name and will not send to both while one is working', async () => {
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    expect(screen.getByRole('button', { name: 'Send' }).disabled).toBe(true);
    // Inside the composer, next to Send, like the model pill on Home.
    expect(screen.getByRole('combobox', { name: 'Send to' }).closest('.composer-toolbar')).toBeTruthy();
    await target('Qwen');
    fireEvent.change(screen.getByLabelText('Follow-up message'), { target: { value: 'next' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(api.streamMessage).toHaveBeenCalledTimes(1);
    expect(api.streamMessage.mock.calls[0][0]).toBe('conv-b');

    // Back to Both while Qwen works: the composer says why instead of
    // offering a box that cannot send.
    await target('Both models');
    expect(screen.getByText('Qwen is still working. Send to Kimi only, or wait.')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Follow-up message' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    await target('Kimi');
    expect(screen.getByRole('textbox', { name: 'Follow-up message' })).toBeTruthy();
  });

  it('closes the composer while both models work', async () => {
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    fireEvent.change(screen.getByLabelText('Follow-up message'), { target: { value: 'next' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(api.streamMessage).toHaveBeenCalledTimes(2);
    expect(screen.getByText('You can follow up when both models finish.')).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Send to' })).toBeNull();
    act(() => openStreams['conv-a'].onDone());
    await waitFor(() => expect(screen.getByText('Qwen is still working. Send to Kimi only, or wait.')).toBeTruthy());
  });

  it('shows what each side cost, its latest turn, and both together', async () => {
    api.fetchComparisonUsage.mockResolvedValue({
      sides: {
        a: { available: true, estimatedCostUsd: 0.042, turns: [{ turn: 1, estimatedCostUsd: 0.042, inputTokens: 12000, outputTokens: 400 }] },
        b: { available: true, estimatedCostUsd: 1.5, turns: [{ turn: 1, estimatedCostUsd: 1.5, inputTokens: 90000 }] },
      },
    });
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    expect((await screen.findByRole('button', { name: /^Side A estimated cost \$0\.042\./ })).textContent).toBe('$0.042total');
    expect(screen.getByRole('button', { name: /^Side B estimated cost \$1\.50\./ })).toBeTruthy();
    // The status line keeps to status and time; the cost has its own place.
    expect(screen.getByRole('status', { name: 'Side A status' }).textContent).toBe('Done · 30s');
    expect(screen.getByText(/Estimated cost \$1\.54/)).toBeTruthy();
    expect(api.fetchComparisonUsage).toHaveBeenCalledWith('cmp-1');
  });

  it('opens both sides\' usage by turn from one switch, with totals', async () => {
    api.fetchComparisonUsage.mockResolvedValue({
      sides: {
        a: {
          available: true,
          estimatedCostUsd: 0.05,
          inputTokens: 11000,
          cachedInputTokens: 1000,
          outputTokens: 600,
          turns: [{ turn: 1, estimatedCostUsd: 0.05, inputTokens: 11000, cachedInputTokens: 1000, outputTokens: 600 }],
        },
        b: { available: true, estimatedCostUsd: 0.3, inputTokens: 2000, outputTokens: 100, turns: [{ turn: 1, estimatedCostUsd: 0.3, inputTokens: 2000, outputTokens: 100 }] },
      },
    });
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    const toggleA = await screen.findByRole('button', { name: /^Side A estimated cost \$0\.05\. Show usage by turn$/ });
    expect(toggleA.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('table')).toBeNull();

    fireEvent.click(toggleA);

    const tableA = screen.getByRole('table', { name: 'Side A usage by turn' });
    expect(screen.getByRole('table', { name: 'Side B usage by turn' })).toBeTruthy();
    const rows = within(tableA).getAllByRole('row').map((r) => Array.from(r.children).map((c) => c.textContent));
    expect(rows).toEqual([
      ['Turn', 'Time', 'Input tokens', 'Output tokens', 'Cost'],
      ['1', '30s', '12K', '600', '$0.05'],
      ['Total', '30s', '12K', '600', '$0.05'],
    ]);
    expect(screen.getAllByRole('button', { name: /Hide usage by turn$/ })).toHaveLength(2);
    expect(screen.getByText('1 turn · 12.6K tokens')).toBeTruthy();
  });

  it('shows no cost for a side the gateway has nothing for, and marks the total as partial', async () => {
    api.fetchComparisonUsage.mockResolvedValue({
      sides: {
        a: { available: true, estimatedCostUsd: 0.2, turns: [{ turn: 1, estimatedCostUsd: 0.2 }] },
        b: { available: false, turns: [] },
      },
    });
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    expect(await screen.findByRole('button', { name: /^Side A estimated cost \$0\.2\./ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Side B estimated cost/ })).toBeNull();
    expect(screen.getByRole('status', { name: 'Side B status' }).textContent).not.toMatch(/\$/);
    expect(screen.getByText(/Estimated cost \$0\.2\+/)).toBeTruthy();
  });

  it('shows a turn the plan covered as included, with no tokens or price, beside a mixed turn by its priced part', async () => {
    api.fetchComparisonUsage.mockResolvedValue({
      sides: {
        a: {
          available: true,
          estimatedCostUsd: 0.05,
          inputTokens: 12000,
          outputTokens: 600,
          includedCalls: 3,
          turns: [
            { turn: 1, estimatedCostUsd: 0.05, inputTokens: 12000, outputTokens: 600, includedCalls: 1 },
            { turn: 2, estimatedCostUsd: null, includedCalls: 2 },
          ],
        },
        b: { available: true, estimatedCostUsd: 0.3, turns: [{ turn: 1, estimatedCostUsd: 0.3 }, { turn: 2, estimatedCostUsd: null }] },
      },
    });
    const twoTurns = [...finishedTurn('p'), ...finishedTurn('q')];
    await openDetail(comparison(), { 'conv-a': session('conv-a', twoTurns), 'conv-b': session('conv-b', twoTurns) });
    const toggleA = await screen.findByRole('button', { name: /^Side A estimated cost \$0\.05\. Show usage by turn$/ });
    // Covered calls never make a side's figure a floor.
    expect(toggleA.textContent).toBe('$0.05total');

    fireEvent.click(toggleA);

    const rowsA = within(screen.getByRole('table', { name: 'Side A usage by turn' })).getAllByRole('row').map((r) => Array.from(r.children).map((c) => c.textContent));
    expect(rowsA).toEqual([
      ['Turn', 'Time', 'Input tokens', 'Output tokens', 'Cost'],
      ['1', '30s', '12K', '600', '$0.05'],
      ['2', '30s', 'Included in your plan'],
      ['Total', '1m 0s', '12K', '600', '$0.05'],
    ]);
    // A turn with nothing priced and no covered calls reads as it always did.
    const rowsB = within(screen.getByRole('table', { name: 'Side B usage by turn' })).getAllByRole('row').map((r) => Array.from(r.children).map((c) => c.textContent));
    expect(rowsB[2]).toEqual(['2', '30s', '0', '0', 'not priced']);
  });

  it('says a side the plan covered whole is included, and leaves it out of the total without a +', async () => {
    api.fetchComparisonUsage.mockResolvedValue({
      sides: {
        a: { available: true, estimatedCostUsd: null, includedCalls: 2, turns: [{ turn: 1, estimatedCostUsd: null, includedCalls: 2 }] },
        b: { available: true, estimatedCostUsd: 0.42, includedCalls: 1, unpricedCalls: 1, turns: [{ turn: 1, estimatedCostUsd: 0.42, includedCalls: 1, unpricedCalls: 1 }] },
      },
    });
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    const sideA = await screen.findByRole('region', { name: 'Side A' });
    await waitFor(() => expect(within(sideA).getByText('Included in your plan')).toBeTruthy());
    expect(within(sideA).queryByRole('button', { name: /estimated cost/ })).toBeNull();
    expect(within(sideA).queryByText(/\$/)).toBeNull();
    // B's + is for its unpriced call alone; A adds nothing and leaves nothing out.
    expect(screen.getByRole('button', { name: /^Side B estimated cost \$0\.42\+\./ })).toBeTruthy();
    expect(screen.getByText(/Estimated cost \$0\.42\+/)).toBeTruthy();
  });

  it('leaves the total without a + when one side was covered whole and the other fully priced', async () => {
    api.fetchComparisonUsage.mockResolvedValue({
      sides: {
        a: { available: true, estimatedCostUsd: null, includedCalls: 2, turns: [{ turn: 1, estimatedCostUsd: null, includedCalls: 2 }] },
        b: { available: true, estimatedCostUsd: 0.42, includedCalls: 1, turns: [{ turn: 1, estimatedCostUsd: 0.42, includedCalls: 1 }] },
      },
    });
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    expect((await screen.findByRole('button', { name: /^Side B estimated cost \$0\.42\./ })).textContent).toBe('$0.42total');
    expect(screen.getByText(/Estimated cost \$0\.42$/)).toBeTruthy();
  });

  it('inside the mobile app, says nothing about the plan for a covered side, in the history or the comparison', async () => {
    hostMock.isMobileShell = true;
    try {
      const covered = comparison();
      covered.sides = covered.sides.map((side) => ({ ...side, usage: { estimatedCostUsd: null, tokens: 0, partial: false, includedCalls: 2 } }));
      api.fetchComparisonUsage.mockResolvedValue({
        sides: {
          a: { available: true, estimatedCostUsd: null, includedCalls: 2, turns: [{ turn: 1, estimatedCostUsd: null, includedCalls: 2 }] },
          b: { available: true, estimatedCostUsd: 0.42, turns: [{ turn: 1, estimatedCostUsd: 0.42 }] },
        },
      });
      mockHistory([covered]);
      api.fetchComparison.mockResolvedValue(covered);
      api.fetchSession.mockImplementation(async (id) => session(id, finishedTurn('p')));
      render(<CompareView models={models} projects={projects} />);

      const row = await screen.findByRole('button', { name: 'Open comparison: Build a dashboard' });
      expect(within(row).queryByText('Included in your plan')).toBeNull();
      fireEvent.click(row);
      await screen.findAllByRole('region');
      await waitFor(() => expect(api.fetchComparisonUsage).toHaveBeenCalled());
      await act(async () => {});
      expect(screen.queryByText('Included in your plan')).toBeNull();
      expect(document.body.textContent).not.toMatch(/\$/);
    } finally {
      hostMock.isMobileShell = false;
    }
  });

  it('shows no cost at all when the server cannot say', async () => {
    api.fetchComparisonUsage.mockResolvedValue(null);
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    await waitFor(() => expect(api.fetchComparisonUsage).toHaveBeenCalled());
    expect(screen.queryByText(/Estimated cost/)).toBeNull();
    expect(screen.queryByLabelText(/estimated cost/)).toBeNull();
  });

  it('holds the cost still while a turn runs, and reads it when the turn finishes and once more after', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const usage = (a, b) => ({
        sides: {
          a: { available: true, estimatedCostUsd: a, turns: [{ turn: 1, estimatedCostUsd: a }] },
          b: { available: true, estimatedCostUsd: b, turns: [{ turn: 1, estimatedCostUsd: b }] },
        },
      });
      const costA = () => screen.getByRole('button', { name: /^Side A estimated cost/ }).textContent;
      const costB = () => screen.getByRole('button', { name: /^Side B estimated cost/ }).textContent;
      api.fetchComparisonUsage.mockResolvedValue(usage(1.25, 2.25));
      await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
      await waitFor(() => expect(costA()).toBe('$1.25total'));

      // The gateway's figure climbs as the running turn's calls land.
      api.fetchComparisonUsage.mockResolvedValue(usage(5.25, 6.25));
      const beforeSend = api.fetchComparisonUsage.mock.calls.length;
      fireEvent.change(screen.getByLabelText('Follow-up message'), { target: { value: 'more' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => expect(api.streamMessage).toHaveBeenCalledTimes(2));
      await act(async () => { vi.advanceTimersByTime(SETTLE_REREAD_MS * 2); });
      expect(api.fetchComparisonUsage.mock.calls.length).toBe(beforeSend);
      expect(costA()).toBe('$1.25total');

      await act(async () => { openStreams['conv-a'].onDone(); });
      await waitFor(() => expect(costA()).toBe('$5.25total'));
      // B is still working, so it keeps the figure from its last finished turn.
      expect(costB()).toBe('$2.25total');
      const afterDone = api.fetchComparisonUsage.mock.calls.length;

      api.fetchComparisonUsage.mockResolvedValue(usage(5.75, 7.25));
      await act(async () => { vi.advanceTimersByTime(SETTLE_REREAD_MS); });
      await waitFor(() => expect(costA()).toBe('$5.75total'));
      expect(api.fetchComparisonUsage.mock.calls.length).toBe(afterDone + 1);
      expect(costB()).toBe('$2.25total');

      await act(async () => { openStreams['conv-b'].onDone(); });
      await waitFor(() => expect(costB()).toBe('$7.25total'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows each side under its model name with a quiet status line', async () => {
    const cmp = comparison();
    cmp.sides[1] = { ...cmp.sides[1], reasoningEffort: 'xhigh' };
    await openDetail(cmp, { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    expect(screen.getByRole('heading', { name: 'Kimi' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Qwen' })).toBeTruthy();
    expect(screen.getByRole('status', { name: 'Side A status' }).textContent).toBe('Done · 30s');
    expect(screen.getByRole('status', { name: 'Side B status' }).textContent).toBe('Done · 30s · xhigh effort');
    // The name has its row to itself; the status sits beneath it.
    const header = screen.getByRole('heading', { name: 'Qwen' }).parentElement;
    expect(within(header).queryByRole('status')).toBeNull();
  });

  it('keeps Delete in the overflow menu, behind a confirmation', async () => {
    api.deleteComparison.mockResolvedValue({ ok: true });
    await openDetail(comparison(), { 'conv-a': session('conv-a'), 'conv-b': session('conv-b') });
    expect(screen.queryByRole('button', { name: /delete/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Comparison actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Delete comparison/ }));
    expect(api.deleteComparison).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.deleteComparison).toHaveBeenCalledWith('cmp-1'));
  });

  it('reports a dropped connection but leaves an agent error to the transcript', async () => {
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    fireEvent.change(screen.getByLabelText('Follow-up message'), { target: { value: 'next' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    act(() => openStreams['conv-a'].onError('Network lost', { code: 'stream_error' }));
    act(() => openStreams['conv-b'].onError('Model refused', { code: 'anton_error' }));
    expect(await screen.findByText('Network lost')).toBeTruthy();
    expect(screen.queryByText('Model refused')).toBeNull();
  });

  it('records which side was better on the latest finished turn', async () => {
    api.recordComparisonVerdict.mockResolvedValue(comparison({ verdict: 'a', verdicts: [{ turnIndex: 0, winner: 'a' }] }));
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    const bar = screen.getByRole('group', { name: 'Which answer was better?' });
    expect(within(bar).queryByText('Saved')).toBeNull();
    // One turn so far: no turn number to read.
    expect(within(bar).queryByText('Turn 1')).toBeNull();
    fireEvent.click(within(bar).getByRole('button', { name: 'Kimi' }));
    await waitFor(() => expect(api.recordComparisonVerdict).toHaveBeenCalledWith('cmp-1', 0, 'a'));
    await waitFor(() => expect(within(bar).getByRole('button', { name: 'Kimi' }).getAttribute('aria-pressed')).toBe('true'));
    expect(within(bar).getByText('Saved')).toBeTruthy();
  });

  describe('analytics', () => {
    const pricedUsage = {
      sides: {
        a: { available: true, estimatedCostUsd: 0.05, inputTokens: 1000, outputTokens: 100, turns: [{ turn: 1, estimatedCostUsd: 0.05 }] },
        b: { available: true, estimatedCostUsd: 0.3, inputTokens: 2000, outputTokens: 100, turns: [{ turn: 1, estimatedCostUsd: 0.3 }] },
      },
    };

    it('records opening the screen, and starting a comparison from New task with no prompt text', async () => {
      mockHistory([]);
      render(<CompareView models={models} projects={projects} />);
      expect(analytics.trackCompareViewOpened).toHaveBeenCalledTimes(1);
      api.createComparison.mockResolvedValue(comparison());
      api.fetchComparison.mockResolvedValue(comparison());
      api.fetchSession.mockImplementation(async (id) => session(id));
      await beginComparison({ text: 'Build a landing page', sides: { a: { model: 'kimi' }, b: { model: 'qwen' } } });
      const [created, details] = analytics.trackComparisonStarted.mock.calls[0];
      expect(created.id).toBe('cmp-1');
      expect(details).toEqual({ fileCount: 0 });
    });

    it('records a follow-up with its target and turn, and a verdict with both costs', async () => {
      api.fetchComparisonUsage.mockResolvedValue(pricedUsage);
      api.recordComparisonVerdict.mockResolvedValue(comparison({ verdict: 'a', verdicts: [{ turnIndex: 0, winner: 'a' }] }));
      await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
      await screen.findByRole('button', { name: /Side A estimated cost \$0\.05/ });

      fireEvent.click(within(screen.getByRole('group', { name: 'Which answer was better?' })).getByRole('button', { name: 'Kimi' }));
      await waitFor(() => expect(analytics.trackComparisonVerdictRecorded).toHaveBeenCalledTimes(1));
      expect(analytics.trackComparisonVerdictRecorded).toHaveBeenCalledWith('cmp-1', expect.objectContaining({
        turnIndex: 0, winner: 'a', models: { a: 'kimi', b: 'qwen' }, changed: false,
        cost: expect.objectContaining({ cost_a_usd: 0.05, cost_b_usd: 0.3, cheaper_side: 'a' }),
      }));

      fireEvent.change(screen.getByLabelText('Follow-up message'), { target: { value: 'next' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => expect(analytics.trackComparisonFollowUpSent).toHaveBeenCalledWith('cmp-1', 'both', 1));
    });

    it('sends no cost with a verdict while usage still describes an earlier turn', async () => {
      // Two finished turns, but the last usage read covers only the first.
      api.fetchComparisonUsage.mockResolvedValue(pricedUsage);
      api.recordComparisonVerdict.mockResolvedValue(comparison({ verdict: 'b', verdicts: [{ turnIndex: 1, winner: 'b' }] }));
      const twoTurns = [...finishedTurn('p'), ...finishedTurn('more')];
      await openDetail(comparison(), { 'conv-a': session('conv-a', twoTurns), 'conv-b': session('conv-b', twoTurns) });
      await screen.findByRole('button', { name: /Side A estimated cost \$0\.05/ });

      fireEvent.click(within(screen.getByRole('group', { name: 'Which answer was better?' })).getByRole('button', { name: 'Qwen' }));
      await waitFor(() => expect(analytics.trackComparisonVerdictRecorded).toHaveBeenCalledTimes(1));
      const [, details] = analytics.trackComparisonVerdictRecorded.mock.calls[0];
      expect(details.turnIndex).toBe(1);
      expect(details.cost).toEqual({ cost_partial: true, cost_stale: true });
    });

    it('records Continue once, even when a partial carry is retried', async () => {
      api.continueComparisonSide
        .mockResolvedValueOnce({ conversationId: 'conv-a', projectId: 'p-real', carriedAll: false })
        .mockResolvedValueOnce({ conversationId: 'conv-a', projectId: 'p-real', carriedAll: true });
      mockHistory([comparison()]);
      api.fetchComparison.mockResolvedValue(comparison());
      api.fetchSession.mockImplementation(async (id) => session(id, finishedTurn('p')));
      render(<CompareView models={models} projects={projects} onOpenTask={vi.fn()} />);
      fireEvent.click(await screen.findByText('Build a dashboard'));
      const paneA = await screen.findByRole('region', { name: 'Side A' });
      fireEvent.click(await within(paneA).findByRole('button', { name: 'Continue' }));
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Continue' }));
      const dialog = await screen.findByRole('dialog');
      await within(dialog).findByRole('alert');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(api.continueComparisonSide).toHaveBeenCalledTimes(2));

      expect(analytics.trackComparisonContinued).toHaveBeenCalledTimes(1);
      expect(analytics.trackComparisonContinued).toHaveBeenCalledWith('cmp-1', expect.objectContaining({
        side: 'a', models: { a: 'kimi', b: 'qwen' }, turns: 1, carriedAll: false,
      }));
    });
  });

  it('offers no verdict until both sides finished', async () => {
    await openDetail(comparison(), {
      'conv-a': session('conv-a', finishedTurn('p')),
      'conv-b': session('conv-b', [{ role: 'user', content: 'p' }]),
    });
    expect(screen.queryByRole('group', { name: 'Which answer was better?' })).toBeNull();
  });

  it('shows a continued side only as far as it was compared', async () => {
    const cmp = comparison();
    cmp.sides[0] = { ...cmp.sides[0], continuedAt: '2026-09-23T11:00:00Z', continuedTurnCount: 1 };
    await openDetail(cmp, {
      'conv-a': session('conv-a', [...finishedTurn('compared'), ...finishedTurn('asked later in its project')]),
      'conv-b': session('conv-b', finishedTurn('compared')),
    });
    // Both sides' answers to the compared turn, and nothing after it.
    expect(screen.getAllByText('answer to compared').length).toBe(2);
    expect(screen.queryByText('answer to asked later in its project')).toBeNull();
    // The first prompt is on the page once, not in each pane.
    expect(screen.queryAllByText('compared')).toHaveLength(0);
    expect(screen.getByRole('status', { name: 'Side A status' }).textContent).toMatch(/^Continued as a task/);
  });

  it('marks the point where the two sides stopped being asked the same thing', async () => {
    await openDetail(comparison(), {
      'conv-a': session('conv-a', [...finishedTurn('p'), ...finishedTurn('only A')]),
      'conv-b': session('conv-b', finishedTurn('p')),
    });
    expect(screen.getByText(/diverged at turn 2/)).toBeTruthy();
  });

  it('re-attaches to a side still running on the server', async () => {
    api.fetchInFlightStatus.mockImplementation(async (id) => ({ in_flight: id === 'conv-b' }));
    api.tailInFlight.mockReturnValue({ abort: vi.fn() });
    await openDetail(comparison(), { 'conv-a': session('conv-a'), 'conv-b': session('conv-b') });
    await waitFor(() => expect(api.tailInFlight).toHaveBeenCalledTimes(1));
    expect(api.tailInFlight.mock.calls[0][0]).toBe('conv-b');
  });

  it('continues with a side into a real project and opens the task', async () => {
    const onOpenTask = vi.fn();
    api.continueComparisonSide.mockResolvedValue({ conversationId: 'conv-a', projectId: 'p-real' });
    mockHistory([comparison()]);
    api.fetchComparison.mockResolvedValue(comparison());
    api.fetchSession.mockImplementation(async (id) => session(id, finishedTurn('p')));
    render(<CompareView models={models} projects={projects} onOpenTask={onOpenTask} />);
    fireEvent.click(await screen.findByText('Build a dashboard'));
    const paneA = await screen.findByRole('region', { name: 'Side A' });
    fireEvent.click(await within(paneA).findByRole('button', { name: 'Continue' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Continue' }));
    // The model's name, for the folder its files land in.
    await waitFor(() => expect(api.continueComparisonSide).toHaveBeenCalledWith('cmp-1', 'a', 'p-real', 'Kimi'));
    await waitFor(() => expect(onOpenTask).toHaveBeenCalledWith('conv-a'));
  });

  it('says when some files stayed behind, retries into the same project, and opens the task once they are all carried', async () => {
    const onOpenTask = vi.fn();
    api.continueComparisonSide
      .mockResolvedValueOnce({ conversationId: 'conv-a', projectId: 'p-real', carriedAll: false })
      .mockResolvedValueOnce({ conversationId: 'conv-a', projectId: 'p-real', carriedAll: true });
    mockHistory([comparison()]);
    api.fetchComparison.mockResolvedValue(comparison());
    api.fetchSession.mockImplementation(async (id) => session(id, finishedTurn('p')));
    render(<CompareView models={models} projects={projects} onOpenTask={onOpenTask} />);
    fireEvent.click(await screen.findByText('Build a dashboard'));
    const paneA = await screen.findByRole('region', { name: 'Side A' });
    fireEvent.click(await within(paneA).findByRole('button', { name: 'Continue' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Continue' }));

    const dialog = await screen.findByRole('dialog');
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/some of the files Kimi made did not come across/);
    expect(onOpenTask).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(onOpenTask).toHaveBeenCalledWith('conv-a'));
    expect(api.continueComparisonSide).toHaveBeenNthCalledWith(2, 'cmp-1', 'a', 'p-real', 'Kimi');
  });

  it('keeps offering the files a continued side left behind, and copies them into the project it continued into', async () => {
    const left = comparison({
      sides: comparison().sides.map((side) => (side.label === 'a'
        ? { ...side, continuedAt: '2026-09-30T10:00:00Z', continuedTurnCount: 1, carryIncomplete: true, continuedProjectId: 'p-real' }
        : side)),
    });
    const done = comparison({
      sides: left.sides.map((side) => (side.label === 'a' ? { ...side, carryIncomplete: false } : side)),
    });
    api.continueComparisonSide.mockResolvedValue({ conversationId: 'conv-a', projectId: 'p-real', carriedAll: true });
    await openDetail(left, { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    const paneA = screen.getByRole('region', { name: 'Side A' });
    expect(within(paneA).getByText(/Some of the files Kimi made are still in this comparison/)).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Side B' })).queryByText(/still in this comparison/)).toBeNull();

    api.fetchComparison.mockResolvedValue(done);
    fireEvent.click(within(paneA).getByRole('button', { name: 'Copy the remaining files' }));

    await waitFor(() => expect(api.continueComparisonSide).toHaveBeenCalledWith('cmp-1', 'a', 'p-real', 'Kimi'));
    await waitFor(() => expect(within(paneA).queryByText(/still in this comparison/)).toBeNull());
  });

  it('says so when copying the remaining files fails, and keeps the offer', async () => {
    const left = comparison({
      sides: comparison().sides.map((side) => (side.label === 'a'
        ? { ...side, continuedAt: '2026-09-30T10:00:00Z', continuedTurnCount: 1, carryIncomplete: true, continuedProjectId: 'p-real' }
        : side)),
    });
    api.continueComparisonSide.mockRejectedValue(new Error('Disk full'));
    await openDetail(left, { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    const paneA = screen.getByRole('region', { name: 'Side A' });

    fireEvent.click(within(paneA).getByRole('button', { name: 'Copy the remaining files' }));

    expect(await within(paneA).findByText('Disk full')).toBeTruthy();
    expect(within(paneA).getByRole('button', { name: 'Copy the remaining files' }).disabled).toBe(false);
  });

  it('drops the offer when a failed copy finds the files it kept are gone', async () => {
    const left = comparison({
      sides: comparison().sides.map((side) => (side.label === 'a'
        ? { ...side, continuedAt: '2026-09-30T10:00:00Z', continuedTurnCount: 1, carryIncomplete: true, continuedProjectId: 'p-real' }
        : side)),
    });
    const cleared = comparison({
      sides: left.sides.map((side) => (side.label === 'a' ? { ...side, carryIncomplete: false } : side)),
    });
    api.continueComparisonSide.mockRejectedValue(new Error('The files this side left behind are gone'));
    await openDetail(left, { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) });
    const paneA = screen.getByRole('region', { name: 'Side A' });

    api.fetchComparison.mockResolvedValue(cleared);
    fireEvent.click(within(paneA).getByRole('button', { name: 'Copy the remaining files' }));

    await waitFor(() => expect(within(paneA).queryByText(/still in this comparison/)).toBeNull());
  });

  it('opens the task when a partial carry is left as it is', async () => {
    const onOpenTask = vi.fn();
    api.continueComparisonSide.mockResolvedValue({ conversationId: 'conv-a', projectId: 'p-real', carriedAll: false });
    mockHistory([comparison()]);
    api.fetchComparison.mockResolvedValue(comparison());
    api.fetchSession.mockImplementation(async (id) => session(id, finishedTurn('p')));
    render(<CompareView models={models} projects={projects} onOpenTask={onOpenTask} />);
    fireEvent.click(await screen.findByText('Build a dashboard'));
    const paneA = await screen.findByRole('region', { name: 'Side A' });
    fireEvent.click(await within(paneA).findByRole('button', { name: 'Continue' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Continue' }));

    fireEvent.click(await within(await screen.findByRole('dialog')).findByRole('button', { name: 'Open the task' }));

    await waitFor(() => expect(onOpenTask).toHaveBeenCalledWith('conv-a'));
    expect(api.continueComparisonSide).toHaveBeenCalledTimes(1);
  });
});


describe('the usage gauge on a new comparison', () => {
  it('reports both picked models to the gauge while on screen, and clears them when it leaves', () => {
    mockHistory([]);
    const setCompareModels = vi.fn();
    const { unmount } = render(withUsage({ ...usage(LOW), setCompareModels }, <NewComparison />));
    const [modelA, modelB] = screen.getAllByLabelText('model');
    fireEvent.change(modelA, { target: { value: 'kimi' } });
    expect(setCompareModels).toHaveBeenLastCalledWith(['kimi']);
    fireEvent.change(modelB, { target: { value: 'qwen' } });
    expect(setCompareModels).toHaveBeenLastCalledWith(['kimi', 'qwen']);
    unmount();
    expect(setCompareModels).toHaveBeenLastCalledWith(null);
  });

  it('reports an open comparison\'s two models to the gauge', async () => {
    const setCompareModels = vi.fn();
    await openDetail(comparison(), { 'conv-a': session('conv-a', finishedTurn('p')), 'conv-b': session('conv-b', finishedTurn('p')) }, { ...usage(LOW), setCompareModels });
    const cmp = comparison();
    expect(setCompareModels).toHaveBeenLastCalledWith([cmp.sides[0].model, cmp.sides[1].model]);
  });
});

describe('filterComparisons', () => {
  const rows = [
    // Newest-first and A–Z disagree here, so each sort is told apart.
    { id: '1', title: 'Alpha', createdAt: '2026-09-02T00:00:00Z', verdict: 'a', sides: [{ model: 'kimi' }, { model: 'qwen' }] },
    { id: '2', title: 'Beta', createdAt: '2026-09-03T00:00:00Z', verdict: null, sides: [{ model: 'glm' }, { model: 'qwen' }] },
  ];
  const ids = (list) => list.map((c) => c.id);

  it('searches prompts and model names', () => {
    expect(ids(filterComparisons(rows, { query: 'bet' }))).toEqual(['2']);
    expect(ids(filterComparisons(rows, { query: 'Kimi' }, (id) => (id === 'kimi' ? 'Kimi K2' : id)))).toEqual(['1']);
  });

  it('filters by model', () => {
    expect(ids(filterComparisons(rows, { model: 'kimi' }))).toEqual(['1']);
    expect(ids(filterComparisons(rows, { model: 'qwen' }))).toEqual(['2', '1']);
  });

  it('filters by verdict and sorts', () => {
    expect(ids(filterComparisons(rows, { verdict: 'none' }))).toEqual(['2']);
    expect(ids(filterComparisons(rows, { verdict: 'judged' }))).toEqual(['1']);
    expect(ids(filterComparisons(rows, { sort: 'recent' }))).toEqual(['2', '1']);
    expect(ids(filterComparisons(rows, { sort: 'oldest' }))).toEqual(['1', '2']);
    expect(ids(filterComparisons(rows, { sort: 'prompt' }))).toEqual(['1', '2']);
  });
});


