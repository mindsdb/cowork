import userEvent from '@testing-library/user-event';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const hostMock = vi.hoisted(() => ({ host: { openExternal: vi.fn() } }));
vi.mock('../../platform/host', () => hostMock);
vi.mock('../hooks/useAccountUser', () => ({ useAccountUser: () => ({ orgId: 'org-1', sub: 'u1' }) }));
const analyticsMock = vi.hoisted(() => ({ trackBillingOpened: vi.fn(), trackUsagePanelAction: vi.fn() }));
vi.mock('../lib/analytics', () => analyticsMock);
const upgradeMock = vi.hoisted(() => ({ open: vi.fn(), canOffer: (tier?: string | null) => tier === 'pro' }));
vi.mock('../hooks/useUpgradeOffer', () => ({
  useUsageActions: () => ({
    visible: <T extends { key: string; tier?: string | null }>(actions: T[] | null | undefined) => (actions || []).filter((a) => a.key !== 'upgrade' || upgradeMock.canOffer(a.tier)),
    isUpgrade: (a: { key: string }) => a.key === 'upgrade',
    openUpgrade: (a: { tier?: string | null }, placement: string) => upgradeMock.open(a.tier, placement),
  }),
}));

import type { CodingEvent, CodingSession } from './api';
import { ComposerLip, NoticeStack } from './ComposerLip';
import type { ComposerNotice } from './composerNotices';
import { accountFailure, failureNotice, messageNotice, pickNotice, recoveryNotice, usageNotice, writesNotice } from './composerNotices';
import { USAGE_ACTIONS, formatResetTime } from '../lib/usageWarnings';
import { MINDS_BALANCE_USE_URL, MINDS_BILLING_URL, consoleUrlFor } from '../../lib/mindsUrls';


function session(overrides: Partial<CodingSession> = {}): CodingSession {
  return {
    schema_version: 1,
    id: 'task-1',
    title: 'Polish the checkout flow',
    engine_id: 'codex',
    engine_adapter_version: '1',
    model: 'gpt-5.6-sol',
    permission_mode: 'supervised',
    status: 'failed',
    run_status: 'failed',
    source_path: '/work/shop',
    workspace_path: '/work/shop-cowork',
    workspace_kind: 'git_worktree',
    source_dirty: false,
    event_count: 1,
    created_at: '2026-08-21T09:00:00Z',
    updated_at: '2026-08-21T09:05:00Z',
    last_error: 'The turn failed.',
    ...overrides,
  };
}


function failure(code: string, detail: string, type: CodingEvent['type'] = 'error'): CodingEvent {
  return {
    schema_version: 1,
    seq: 1,
    timestamp: '2026-08-21T09:00:01Z',
    type,
    title: '',
    text: 'The turn failed.',
    phase: 'failed',
    data: type === 'session' ? { status: 'failed', code, detail } : { code, detail },
  };
}


function renderFailure(code: string, detail: string, task = session()) {
  const onChooseModel = vi.fn();
  const onAddCredits = vi.fn();
  const onViewBudgets = vi.fn();
  const notice = failureNotice(accountFailure(task, undefined, failure(code, detail)), 'GPT 5.6 Sol');
  if (!notice) throw new Error(`no notice for ${code}`);
  const view = render(<ComposerLip notice={notice} onChooseModel={onChooseModel} onAddCredits={onAddCredits} onViewBudgets={onViewBudgets} onReopen={vi.fn()} onDismiss={vi.fn()} />);
  return { ...view, onChooseModel, onAddCredits, onViewBudgets };
}


describe('ComposerLip', () => {
  it('turns a credit failure into one recovery action, with the rest and technical detail on demand', async () => {
    const user = userEvent.setup();
    const { onChooseModel, onAddCredits, container } = renderFailure('insufficient_credits', 'server returned 402 Payment Required');

    expect(screen.getByText('GPT 5.6 Sol needs credits.')).toBeInTheDocument();
    expect(screen.getByText('Add credits or choose another model, then continue in this task.')).toBeInTheDocument();
    expect(container.querySelector('.code-composer-lip.is-danger')).not.toBeNull();
    expect(screen.queryByText(/server returned 402/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Choose model' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add credits' }));
    expect(onAddCredits).toHaveBeenCalledWith('token_limit');

    await user.click(screen.getByRole('button', { name: 'Choose another model' }));
    expect(onChooseModel).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: 'Show details' }));
    expect(screen.getByText('server returned 402 Payment Required')).toBeVisible();
  });

  it('shows a detail toggle as a link, with no menu', () => {
    renderFailure('rate_limited', 'exceeded retry limit, last status: 429 Too Many Requests');
    expect(screen.queryByRole('button', { name: 'More options' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
    expect(screen.getByText(/429 Too Many Requests/)).toBeVisible();
  });

  it('starts a title with a capital even when the model name does not', () => {
    const notice = failureNotice(accountFailure(session(), undefined, failure('insufficient_credits', '402')), 'gpt');
    expect(notice?.title).toBe('Gpt needs credits');
  });

  it('reads the failure code from the terminal session event when the raw agent error carries none', () => {
    const task = session();
    const raw = { ...failure('', ''), data: {} };
    const notice = failureNotice(accountFailure(task, failure('insufficient_credits', '402', 'session'), raw), 'GPT 5.6 Sol');
    expect(notice?.title).toBe('GPT 5.6 Sol needs credits');
  });

  it('asks for a fresh sign-in when the model credential is rejected, with no invented sign-in action', () => {
    renderFailure('model_authentication_failed', 'server returned 401 Unauthorized');
    expect(screen.getByText('Your sign-in does not match this server.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add credits' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose model' })).toBeInTheDocument();
  });

  it('offers a model change when the chosen model is not available', () => {
    const { onChooseModel } = renderFailure('model_unavailable', 'server returned 404 model not found');
    expect(screen.getByText('GPT 5.6 Sol is not available.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add credits' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Choose model' }));
    expect(onChooseModel).toHaveBeenCalledOnce();
  });

  it('says zero data retention rules the model out and offers a model change, not a sign-in', () => {
    const { onChooseModel } = renderFailure('zdr_restricted', 'server returned 403');
    expect(screen.getByText("GPT 5.6 Sol isn't available under zero data retention.")).toBeInTheDocument();
    expect(screen.queryByText('GPT 5.6 Sol is not available.')).not.toBeInTheDocument();
    expect(screen.getByText(/Zero data retention is on for your organization/)).toBeInTheDocument();
    expect(screen.queryByText('Your sign-in does not match this server.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add credits' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Choose model' }));
    expect(onChooseModel).toHaveBeenCalledOnce();
  });

  it('shows a rate limit as a wait, not a failure, without offering a model change or credits', () => {
    const { container } = renderFailure('rate_limited', 'exceeded retry limit, last status: 429 Too Many Requests');
    expect(screen.getByText('MindsHub is receiving requests too quickly.')).toBeInTheDocument();
    expect(container.querySelector('.code-composer-lip.is-warning')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Choose model' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add credits' })).not.toBeInTheDocument();
  });

  const ALLOWANCE_RESETS = 'Add credits to continue now, or wait for the allowance to reset, then continue in this task.';
  it.each([
    ['included_allowance_exhausted', 'Your included allowance is used up', ALLOWANCE_RESETS, 'included_allowance_exhausted'],
    ['free_air_daily_spend_fuse_exceeded', 'Free models are paused', 'They resume when the daily budget resets. Add credits or choose another model to continue now.', 'free_serving_paused'],
    ['window_allowance_exhausted', "You've used your plan limit", 'Add credits to continue now, or wait until more is available, then continue in this task.', 'window_allowance_exhausted'],
  ])('offers credits when %s blocks the turn until a reset', (code, title, body, billingTrigger) => {
    const { onAddCredits } = renderFailure(code, 'upstream 429');
    expect(screen.getByText(`${title}.`)).toBeInTheDocument();
    expect(screen.getByText(body)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add credits' }));
    // Reported under chat mode's billing_opened trigger for the same condition,
    // not as a drained wallet.
    expect(onAddCredits).toHaveBeenCalledWith(billingTrigger);
    expect(screen.getByRole('button', { name: 'Show details' })).toBeInTheDocument();
  });

  describe('a spent plan window with the balance empty', () => {
    const spent = (extra: Record<string, unknown>) => {
      const event = failure('window_allowance_exhausted', 'upstream 429');
      return { ...event, data: { ...event.data, ...extra } };
    };
    const resetAt = new Date(Date.now() + 2 * 3600 * 1000).toISOString();

    it('names the session limit and when more is available, as chat does', () => {
      const notice = failureNotice(accountFailure(session(), undefined, spent({ window: '5h', reset_at: resetAt })), 'GPT 5.6 Sol');
      expect(notice?.title).toBe("You've used your session limit");
      expect(notice?.body).toBe(`Add credits to continue now, or wait until ${formatResetTime(resetAt)}, then continue in this task.`);
      expect(notice).toMatchObject({ addCredits: true, billingTrigger: 'window_allowance_exhausted' });
    });

    it('names the weekly limit and waits for more when the stop carries no time', () => {
      const notice = failureNotice(accountFailure(session(), undefined, spent({ window: '7d' })), 'GPT 5.6 Sol');
      expect(notice?.title).toBe("You've used your weekly limit");
      expect(notice?.body).toBe('Add credits to continue now, or wait until more is available, then continue in this task.');
    });

    it('asks a member to have an admin add funds, with the time when there is one', () => {
      const timed = failureNotice(accountFailure(session(), undefined, spent({ window: '5h', reset_at: resetAt })), 'GPT 5.6 Sol', undefined, true, { asksAdmin: true });
      expect(timed?.body).toBe(`Ask an admin of your organization to add funds, or wait until ${formatResetTime(resetAt)}, then continue in this task.`);
      const untimed = failureNotice(accountFailure(session(), undefined, spent({ window: '5h' })), 'GPT 5.6 Sol', undefined, true, { asksAdmin: true });
      expect(untimed?.body).toBe('Ask an admin of your organization to add funds, or wait until more is available, then continue in this task.');
    });
  });

  it('offers credits or another model when the plan does not cover the model', async () => {
    const user = userEvent.setup();
    const { onAddCredits, onChooseModel } = renderFailure('model_not_in_tier', 'upstream 403');
    expect(screen.getByText('GPT 5.6 Sol needs credits.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add credits' }));
    expect(onAddCredits).toHaveBeenCalledWith('model_not_in_tier');
    await user.click(screen.getByRole('button', { name: 'Choose another model' }));
    expect(onChooseModel).toHaveBeenCalledOnce();
  });

  describe('with balance use beyond the plan off (ENG-4707)', () => {
    const offFailure = (code: string, extra: Record<string, unknown> = {}) => {
      const event = failure(code, 'upstream 429');
      return { ...event, data: { ...event.data, balance_use: 'off', ...extra } };
    };
    const renderOff = (code: string, extra: Record<string, unknown> = {}, walletEmpty = false) => {
      const handlers = { onChooseModel: vi.fn(), onAddCredits: vi.fn(), onTurnOnBalanceUse: vi.fn() };
      const notice = failureNotice(accountFailure(session(), undefined, offFailure(code, extra)), 'GPT 5.6 Sol', undefined, walletEmpty);
      if (!notice) throw new Error(`no notice for ${code}`);
      render(<ComposerLip notice={notice} {...handlers} onReopen={vi.fn()} onDismiss={vi.fn()} />);
      return { notice, ...handlers };
    };

    it('points a spent window at the Billing setting instead of credits', () => {
      const { notice, onTurnOnBalanceUse, onAddCredits } = renderOff('window_allowance_exhausted', { window: '5h' });
      expect(notice.billingTrigger).toBe('balance_use_off');
      expect(screen.getByText("You've used your session limit.")).toBeInTheDocument();
      expect(screen.getByText('Paused until more is available. To keep going now, turn on balance use in Billing to pay at API rates.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Add credits' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Turn on balance use' }));
      expect(onTurnOnBalanceUse).toHaveBeenCalledOnce();
      expect(onAddCredits).not.toHaveBeenCalled();
      // Every other step is a link too, with no menu.
      expect(screen.getByRole('button', { name: 'Show details' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'More options' })).toBeNull();
    });

    it('says when the window frees up once the stop carries reset_at', () => {
      const resetAt = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
      renderOff('window_allowance_exhausted', { window: '7d', reset_at: resetAt });
      expect(screen.getByText("You've used your weekly limit.")).toBeInTheDocument();
      expect(screen.getByText(`Paused until ${formatResetTime(resetAt)}. To keep going now, turn on balance use in Billing to pay at API rates.`)).toBeInTheDocument();
    });

    it('with an empty wallet, offers a member no Add credits and records no funds trigger', () => {
      const notice = failureNotice(accountFailure(session(), undefined, offFailure('window_allowance_exhausted', { window: '5h' })), 'GPT 5.6 Sol', undefined, true, { asksAdmin: true });
      if (!notice) throw new Error('no notice');
      expect(notice.addCredits).toBe(false);
      expect(notice.fundsTrigger).toBeUndefined();
      render(<ComposerLip notice={notice} onChooseModel={vi.fn()} onAddCredits={vi.fn()} onTurnOnBalanceUse={vi.fn()} onReopen={vi.fn()} onDismiss={vi.fn()} />);
      expect(screen.queryByRole('button', { name: 'Add credits' })).toBeNull();
    });

    it.each([['window_allowance_exhausted', { window: '5h' }, 'Paused until more is available.'], ['model_not_in_tier', {}, '']])(
      '%s asks someone who cannot change the plan to get an owner to turn on balance use, with no button for it', (code, extra, lead) => {
        const notice = failureNotice(accountFailure(session(), undefined, offFailure(code, extra)), 'GPT 5.6 Sol', undefined, false, { asksOwner: true });
        if (!notice) throw new Error('no notice');
        expect(notice.turnOnBalanceUse).toBeUndefined();
        render(<ComposerLip notice={notice} onChooseModel={vi.fn()} onAddCredits={vi.fn()} onTurnOnBalanceUse={vi.fn()} onReopen={vi.fn()} onDismiss={vi.fn()} />);
        expect(screen.getByText(`${lead ? `${lead} ` : ''}Ask an owner of your organization to turn on balance use.`)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Turn on balance use' })).toBeNull();
      });

    it('asks a role that may add funds itself only for the setting, and keeps Add credits', () => {
      const notice = failureNotice(accountFailure(session(), undefined, offFailure('window_allowance_exhausted', { window: '5h' })), 'GPT 5.6 Sol', undefined, true, { asksOwner: true });
      if (!notice) throw new Error('no notice');
      expect(notice.body).toBe('Paused until more is available. Ask an owner of your organization to turn on balance use.');
      expect(notice.addCredits).toBe(true);
    });

    it('with an empty wallet, asks for funds too and shows Add credits beside the setting', () => {
      const { onAddCredits, onTurnOnBalanceUse } = renderOff('window_allowance_exhausted', { window: '5h' }, true);
      expect(screen.getByText('Paused until more is available. To keep going now, turn on balance use and add funds in Billing to pay at API rates.')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Turn on balance use' }));
      expect(onTurnOnBalanceUse).toHaveBeenCalledOnce();
      fireEvent.click(screen.getByRole('button', { name: 'Add credits' }));
      expect(onAddCredits).toHaveBeenCalledWith('window_allowance_exhausted');
    });

    it('with an empty wallet, a model outside the plan shows balance use and Add credits', () => {
      const { onAddCredits } = renderOff('model_not_in_tier', { required_tier: 'pro' }, true);
      expect(screen.getByText('Upgrade, or turn on balance use and add funds in Billing to use it at API rates.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Upgrade|Get Plus/ })).toBeNull();
      expect(screen.getByRole('button', { name: 'Turn on balance use' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Add credits' }));
      expect(onAddCredits).toHaveBeenCalledWith('model_not_in_tier');
    });

    it('names the plan when the stop carries no window', () => {
      renderOff('window_allowance_exhausted');
      expect(screen.getByText("You've used your plan limit.")).toBeInTheDocument();
    });

    it('leads a model outside the plan with balance use and no upgrade, as with the setting on', () => {
      const { onTurnOnBalanceUse } = renderOff('model_not_in_tier', { required_tier: 'pro' });
      expect(screen.getByText("GPT 5.6 Sol isn't in your plan.")).toBeInTheDocument();
      expect(screen.getByText('Upgrade, or turn on balance use in Billing to use it at API rates.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Upgrade|Get Plus/ })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Turn on balance use' }));
      expect(onTurnOnBalanceUse).toHaveBeenCalledOnce();
      expect(screen.queryByRole('button', { name: 'Add credits' })).toBeNull();
    });

    it('offers only balance use when no plan can be bought', () => {
      const { onTurnOnBalanceUse } = renderOff('model_not_in_tier');
      expect(screen.queryByRole('button', { name: /Upgrade|Get Plus/ })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Turn on balance use' }));
      expect(onTurnOnBalanceUse).toHaveBeenCalledOnce();
    });

    it('carries a usage warning\'s balance-use action onto the lip', () => {
      const notice = usageNotice({ kind: 'window_exhausted', tone: 'danger', title: 'Session limit used up', actions: [USAGE_ACTIONS.turnOnBalanceUse] });
      expect(notice?.usageActions).toEqual([USAGE_ACTIONS.turnOnBalanceUse]);
    });

    it('keeps the credits notice when the flag is anything but off', () => {
      const event = failure('window_allowance_exhausted', 'upstream 429');
      const notice = failureNotice(accountFailure(session(), undefined, { ...event, data: { ...event.data, balance_use: 'on' } }), 'GPT');
      expect(notice).toMatchObject({ addCredits: true, billingTrigger: 'window_allowance_exhausted' });
      expect(notice?.turnOnBalanceUse).toBeUndefined();
    });
  });

  it('names a spent budget, opens Budgets, offers a model change for MindsHub Air, and never credits', async () => {
    const user = userEvent.setup();
    const { onChooseModel, onViewBudgets } = renderFailure('budget_exceeded', 'upstream 402');
    expect(screen.getByText("A budget is used up.")).toBeInTheDocument();
    expect(screen.getByText('An administrator can raise it in Budgets, or choose an available model to continue in this task.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add credits' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View budgets' }));
    expect(onViewBudgets).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: 'Choose another model' }));
    expect(onChooseModel).toHaveBeenCalledOnce();
  });

  it.each([
    ['org', "Your organization's budget is used up.", 'An owner or admin can raise it'],
    ['workspace', "This workspace's budget is used up.", 'An administrator can raise it'],
    ['api_key', "This API key's budget is used up.", 'An administrator can raise it'],
    ['team', "Your team's budget is used up.", 'An administrator can raise it'],
    ['user', 'Your budget is used up.', 'An administrator can raise it'],
    ['guild', 'A budget is used up.', 'An administrator can raise it'],
  ])('names whose budget stopped the turn when the failure says %s', (scope, title, raiser) => {
    const event = failure('budget_exceeded', 'upstream 402');
    event.data.budget_scope = scope;
    const notice = failureNotice(accountFailure(session(), undefined, event), 'GPT 5.6 Sol');
    render(<ComposerLip notice={notice!} onChooseModel={vi.fn()} onAddCredits={vi.fn()} onViewBudgets={vi.fn()} onReopen={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.getByText(title)).toBeInTheDocument();
    expect(screen.getByText(`${raiser} in Budgets, or choose an available model to continue in this task.`)).toBeInTheDocument();
  });

  it.each([
    ['org', 'month', "Your organization's monthly budget is used up."],
    ['workspace', 'day', "This workspace's daily budget is used up."],
    ['api_key', 'year', "This API key's yearly budget is used up."],
    ['team', 'month', "Your team's monthly budget is used up."],
    ['all_members', 'day', 'Your daily budget is used up.'],
    ['guild', 'day', 'A daily budget is used up.'],
    ['workspace', 'week', "This workspace's budget is used up."],
  ])('names the %s budget\'s %s period when the failure carries it', (scope, period, title) => {
    const event = failure('budget_exceeded', 'upstream 402');
    event.data.budget_scope = scope;
    event.data.budget_period = period;
    const notice = failureNotice(accountFailure(session(), undefined, event), 'GPT 5.6 Sol');
    render(<ComposerLip notice={notice!} onChooseModel={vi.fn()} onAddCredits={vi.fn()} onViewBudgets={vi.fn()} onReopen={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.getByText(title)).toBeInTheDocument();
  });

  it('names the model a per-model budget stops, by its catalog label or else its alias', () => {
    const event = failure('budget_exceeded', 'upstream 402');
    event.data.budget_scope = 'workspace';
    event.data.budget_model = 'haiku-4-5';
    const labelled = failureNotice(accountFailure(session(), undefined, event), 'GPT 5.6 Sol', (id) => (id === 'haiku-4-5' ? 'Claude Haiku' : id));
    expect(labelled!.body).toBe("Claude Haiku can't run until an administrator raises it in Budgets. Choose another model to continue in this task.");
    const bare = failureNotice(accountFailure(session(), undefined, event), 'GPT 5.6 Sol');
    expect(bare!.body).toMatch(/^haiku-4-5 can't run until an administrator/);
    delete event.data.budget_model;
    const allModels = failureNotice(accountFailure(session(), undefined, event), 'GPT 5.6 Sol');
    expect(allModels!.body).toBe('An administrator can raise it in Budgets, or choose an available model to continue in this task.');
  });

  it('shows nothing for a limit once new work has started or while the task reopens', () => {
    const credits = failure('insufficient_credits', '402');
    expect(accountFailure(session({ status: 'running', run_status: 'running' }), undefined, credits)).toBeNull();
    expect(accountFailure(session({ run_status: 'recovering' }), undefined, credits)).toBeNull();
    expect(accountFailure(session(), undefined, credits, true)).toBeNull();
    expect(accountFailure(session(), undefined, failure('runtime_crashed', 'exit 137'))).toBeNull();
  });

  it('shows one notice at a time, most blocking first, and lets a warning be dismissed', () => {
    const blocked = failureNotice(accountFailure(session(), undefined, failure('insufficient_credits', '402')), 'GPT');
    const error = messageNotice('error', 'Could not send your message.');
    const workspace = messageNotice('workspace', 'The source folder has uncommitted changes.');
    expect(pickNotice([blocked, error, workspace], new Set())?.key).toBe(blocked?.key);
    expect(pickNotice([null, error, workspace], new Set())?.key).toBe(error?.key);
    expect(pickNotice([null, error, workspace], new Set([error!.key]))?.key).toBe(workspace?.key);

    const onDismiss = vi.fn();
    render(<ComposerLip notice={workspace!} onChooseModel={vi.fn()} onAddCredits={vi.fn()} onReopen={vi.fn()} onDismiss={onDismiss} />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledWith(workspace!.key);
  });

  function renderRecovery(task: CodingSession, latestError?: CodingEvent, recovering = false) {
    const onReopen = vi.fn();
    const notice = recoveryNotice(task, undefined, latestError, recovering);
    if (!notice) throw new Error('no recovery notice');
    render(<ComposerLip notice={notice} onChooseModel={vi.fn()} onAddCredits={vi.fn()} onReopen={onReopen} onDismiss={vi.fn()} />);
    return { notice, onReopen };
  }

  it('offers one Reopen task action when the task computer goes offline, with its error behind Details', () => {
    const { onReopen } = renderRecovery(
      session({ status: 'interrupted', run_status: 'interrupted', computer_status: 'offline', last_error: 'Computer disconnected' }),
      { ...failure('', ''), text: 'Computer disconnected', data: {} },
    );

    expect(screen.getByText('Task paused.')).toBeInTheDocument();
    expect(screen.getByText(/conversation is safe; reopen it there or choose another compatible computer/)).toBeInTheDocument();
    expect(screen.queryByText('Computer disconnected')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reopen task' }));
    expect(onReopen).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
    expect(screen.getByText('Computer disconnected')).toBeVisible();
  });

  it('says that reopening restores the copy but does not continue the interrupted turn', () => {
    const { onReopen } = renderRecovery(session({ status: 'interrupted', run_status: 'interrupted' }));

    expect(screen.getByText(/send a message to continue the interrupted work/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /resume/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reopen task' }));
    expect(onReopen).toHaveBeenCalledOnce();
  });

  it('keeps the generic paused-task recovery for failure codes it does not know', () => {
    const task = session();
    const unknown = failure('runtime_crashed', 'worker exited with code 137');
    expect(failureNotice(accountFailure(task, undefined, unknown), 'GPT 5.6 Sol')).toBeNull();
    renderRecovery(task, unknown);

    expect(screen.getByRole('button', { name: 'Reopen task' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Choose model' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
    expect(screen.getByText('worker exited with code 137')).toBeVisible();
  });

  it('says a task whose workspace could not be prepared never started, with nothing to reopen', () => {
    renderRecovery(
      session({ workspace_path: '', last_error: 'The task workspace could not be prepared: disk is full' }),
      { ...failure('', ''), title: 'Task did not start', text: 'The task workspace could not be prepared: disk is full', data: {} },
    );

    expect(screen.getByText('Task did not start.')).toBeInTheDocument();
    expect(screen.getByText(/the agent never ran/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reopen task' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
    expect(screen.getByText(/disk is full/)).toBeVisible();
  });

  it('shows the start-again notice if startup interrupted local workspace preparation', () => {
    renderRecovery(session({ status: 'interrupted', run_status: 'interrupted', computer_is_local: true, workspace_path: '' }));

    expect(screen.getByText('Task did not start.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reopen task' })).toBeNull();
  });

  it('can reopen an interrupted remote task without a local workspace path', () => {
    const { onReopen } = renderRecovery(session({ status: 'interrupted', run_status: 'interrupted', computer_is_local: false, workspace_path: '' }));

    fireEvent.click(screen.getByRole('button', { name: 'Reopen task' }));
    expect(onReopen).toHaveBeenCalledOnce();
  });

  it('shows the reconnect in progress with the action held until it finishes', () => {
    renderRecovery(session({ status: 'interrupted', run_status: 'recovering' }));

    expect(screen.getByText('Reopening task.')).toBeInTheDocument();
    expect(screen.getByText('Reconnecting to the task files…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reopening…' })).toBeDisabled();
  });

  it('leaves an account limit to its own notice rather than a paused-task one', () => {
    expect(recoveryNotice(session(), undefined, failure('insufficient_credits', '402'))).toBeNull();
    expect(recoveryNotice(session({ status: 'running', run_status: 'running' }), undefined, undefined)).toBeNull();
  });

  it('offers to allow edits on a task held to a read-only sandbox', async () => {
    const onAllowWrites = vi.fn();
    const notice = writesNotice(session({ status: 'completed', run_status: 'ready', workspace_kind: 'direct_folder', writes_allowed: false }));
    if (!notice) throw new Error('no writes notice');
    render(<ComposerLip notice={notice} onChooseModel={vi.fn()} onAddCredits={vi.fn()} onReopen={vi.fn()} onAllowWrites={onAllowWrites} onDismiss={vi.fn()} />);

    expect(screen.getByText(/no Git history/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Allow edits' }));
    expect(onAllowWrites).toHaveBeenCalledOnce();
  });

  it('holds Allow edits while a turn runs', () => {
    const notice = writesNotice(session({ status: 'running', run_status: 'running', writes_allowed: false }));
    if (!notice) throw new Error('no writes notice');
    render(<ComposerLip notice={notice} onChooseModel={vi.fn()} onAddCredits={vi.fn()} onReopen={vi.fn()} onDismiss={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Allow edits' })).toBeDisabled();
  });

  it('says nothing about edits once they are allowed, under Full access, or to an older server', () => {
    expect(writesNotice(session({ writes_allowed: true }))).toBeNull();
    expect(writesNotice(session({ writes_allowed: false, permission_mode: 'full_access' }))).toBeNull();
    expect(writesNotice(session())).toBeNull();
  });
});


describe('ComposerLip with a usage warning', () => {
  const base = { onChooseModel: () => {}, onAddCredits: () => {}, onReopen: () => {}, onDismiss: () => {} };
  const forOrg = (url: string) => consoleUrlFor(url, { organizationId: 'org-1', subject: 'u1' });
  beforeEach(() => {
    hostMock.host.openExternal.mockClear();
    analyticsMock.trackBillingOpened.mockClear();
  });

  it('draws as chat\'s usage bar: the full copy and every action as a link, with no menu', async () => {
    const notice = usageNotice({
      kind: 'window_exhausted', tone: 'danger', title: 'Session limit used up', body: 'Tasks on your plan are paused until 3:40 PM.',
      actions: [USAGE_ACTIONS.turnOnBalanceUse, USAGE_ACTIONS.addFunds],
    })!;
    const { container } = render(<ComposerLip {...base} notice={notice} />);
    expect(container.querySelector('.usage-bar.code-composer-lip')).not.toBeNull();
    expect(screen.getByText('Session limit used up.')).toBeInTheDocument();
    expect(screen.getByText('Tasks on your plan are paused until 3:40 PM.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: USAGE_ACTIONS.turnOnBalanceUse.label })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'More options' })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: USAGE_ACTIONS.addFunds.label }));
    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledWith('usage_notice', 'code');
    expect(hostMock.host.openExternal).toHaveBeenCalledWith(forOrg(MINDS_BILLING_URL)); // not the billing owner, as chat
    await userEvent.click(screen.getByRole('button', { name: USAGE_ACTIONS.turnOnBalanceUse.label }));
    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledWith('balance_use_off', 'code');
    expect(hostMock.host.openExternal).toHaveBeenCalledWith(forOrg(MINDS_BALANCE_USE_URL));
  });

  it('offers a plan upgrade only where one can be bought, opened from Code\'s composer', async () => {
    const upgradeTo = (tier: string) => ({ key: 'upgrade', label: `Upgrade to ${tier}`, tier });
    const notice = usageNotice({ kind: 'window_exhausted', tone: 'danger', title: 'Session limit used up', actions: [upgradeTo('pro'), upgradeTo('plus')] })!;
    render(<ComposerLip {...base} notice={notice} />);
    expect(screen.queryByRole('button', { name: 'Upgrade to plus' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Upgrade to pro' }));
    expect(upgradeMock.open).toHaveBeenCalledWith('pro', 'code_composer');
  });

  it('opens Settings for View usage when the surface can', async () => {
    const notice = usageNotice({ kind: 'free_low', tone: 'warning', title: '8% of your free allowance left', actions: [USAGE_ACTIONS.viewUsage] })!;
    const onViewUsage = vi.fn();
    render(<ComposerLip {...base} notice={notice} onViewUsage={onViewUsage} />);
    await userEvent.click(screen.getByRole('button', { name: USAGE_ACTIONS.viewUsage.label }));
    expect(onViewUsage).toHaveBeenCalledTimes(1);
    expect(hostMock.host.openExternal).not.toHaveBeenCalled();
  });

  it('can be dismissed', async () => {
    const onDismiss = vi.fn();
    const notice = usageNotice({ kind: 'balance_low', dismissKey: 'balance_low:2', tone: 'warning', title: 'Balance running low', actions: [] })!;
    render(<ComposerLip {...base} notice={notice} onDismiss={onDismiss} />);
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledWith('usage:balance_low:2');
  });
});

describe('ComposerLip for a member who cannot add funds', () => {
  it.each([
    ['insufficient_credits', /Ask an admin of your organization to add funds, or choose another model/],
    ['model_not_in_tier', /Ask an admin of your organization to add funds, or choose another model/],
    ['included_allowance_exhausted', /Ask an admin of your organization to add funds, or wait for the allowance to reset/],
    ['window_allowance_exhausted', /Ask an admin of your organization to add funds, or wait until more is available/],
    ['free_air_daily_spend_fuse_exceeded', /Ask an admin of your organization to add funds, or choose another model/],
  ])('asks an admin on %s and offers no Add credits', (code, body) => {
    const notice = failureNotice(accountFailure(session(), undefined, failure(code, '402')), 'GPT 5.6 Sol', undefined, false, { asksAdmin: true });
    if (!notice) throw new Error(`no notice for ${code}`);
    render(<ComposerLip notice={notice} onChooseModel={vi.fn()} onAddCredits={vi.fn()} onReopen={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.getByText(body)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add credits' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Choose model' })).toBeInTheDocument();
  });
});


describe('NoticeStack', () => {
  const card = (key: string, title: string): ComposerNotice => ({ key, tone: 'warning', title });

  it('draws at most two edges, nearest last, and brings the chosen notice forward', () => {
    const onShow = vi.fn();
    render(<NoticeStack behind={[card('a', 'Allow edits'), card('b', 'Workspace'), card('c', 'Third')]} onShow={onShow} />);
    const edges = screen.getAllByRole('button');
    expect(edges.map((edge) => edge.getAttribute('aria-label'))).toEqual(['Show Workspace', 'Show Allow edits']);
    expect(edges[1]).toHaveClass('is-depth-1');
    fireEvent.click(edges[1]);
    expect(onShow).toHaveBeenCalledWith('a');
  });

  it('names the queue, which has no title of its own', () => {
    render(<NoticeStack behind={[{ key: 'queue', tone: 'neutral', title: '', queue: true }]} onShow={() => {}} />);
    expect(screen.getByRole('button', { name: 'Show Queued instructions' })).toBeInTheDocument();
  });

  it('draws nothing with nothing behind', () => {
    const { container } = render(<NoticeStack behind={[]} onShow={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });
});
