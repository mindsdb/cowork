import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// Regression (ENG-1286, review on PR #636): the "No limit" checkbox wrote
// `String(spec.unlimited)` — a key that does not exist on BUDGET_FIELDS, so it
// wrote the literal string "undefined". The feature was dead on arrival and
// shipped green, because the lib-level tests exercise isBudgetUnlimited /
// resolveBudgetRestore only with well-formed inputs and nothing rendered the
// checkbox. Everything downstream then failed quietly rather than loudly:
// Number('undefined') >= max is NaN >= max is false, so the box re-rendered
// unchecked; clampBudgets saw NaN and dropped the key, so the save wrote
// nothing at all.
//
// These tests assert the value submitted on Save and the rendered draft.
// Editing must not write into shared App state.
vi.mock('../../api', () => ({
  fetchHealth: vi.fn(async () => ({})),
  validateSettings: vi.fn(async () => ({ ok: true })),
  revealSettingKey: vi.fn(async () => ''),
  testProviders: vi.fn(async () => ({})),
}));
vi.mock('../../../platform/host', () => ({
  host: {
    isElectron: true,
    isMac: () => true,
    openExternal: vi.fn(),
    serverDiagnostics: vi.fn(async () => ({})),
    checkForUpdates: vi.fn(async () => ({ ok: true, offline: false, updateAvailable: false, uiUpdateAvailable: false, serverUpdateAvailable: false, shellUpdateAvailable: false })),
    applyUpdate: vi.fn(async () => true),
  },
  getVersionInfo: vi.fn(async () => ({ app: '2.26.7.29.1', ui: null, source: 'bundled' })),
  isElectron: true,
  getAccessToken: vi.fn(async () => null),
}));
vi.mock('../../lib/analytics', () => ({
  trackSettingsOpened: vi.fn(), trackSettingsSectionViewed: vi.fn(), trackSettingsChanged: vi.fn(),
  resetDeviceIdentity: vi.fn(),
}));
vi.mock('../ChannelsView', () => ({ default: () => <div data-testid="channels-stub" /> }));

import SettingsView from './SettingsView';
import { host } from '../../../platform/host';
import { BUDGET_FIELDS, diffSettingsForWrite } from '../../lib/settingsTransform';

// The budget group only renders when the server served every budget key — an
// older server hides it entirely rather than 400ing the save.
const withBudgets = (over = {}) => ({
  maxToolRounds: '50',
  maxContinuations: '5',
  maxTurnTokens: '1250000',
  ...over,
});

const baseProps = (settings) => ({
  settings,
  setSetting: vi.fn(), onSave: vi.fn(),
  theme: 'dark', onThemeChange: vi.fn(),
  skin: 'default', onSkinChange: vi.fn(),
  customTheme: {}, onCustomThemeChange: vi.fn(),
  agentLabel: 'Anton',
  section: 'agent',
  onSectionChange: vi.fn(),
  shellUpdate: null,
  onDownloadShellUpdate: vi.fn(),
});

// Matched on the aria-label directly. The checkbox sits inside a <label> that
// also carries its visible text, so `getByLabelText` matches BOTH the control
// and the text node, and `getByRole(name:)` misses because the wrapper changes
// the computed accessible name.
const findNoLimit = () => screen.queryAllByRole('checkbox')
  .find((el) => el.getAttribute('aria-label') === 'No limit');
const noLimitBox = () => {
  const el = findNoLimit();
  if (!el) throw new Error('no "No limit" checkbox rendered');
  return el;
};

// Advanced Settings defaults to collapsed — every test below needs its
// fields visible first.
const expandAdvanced = () => fireEvent.click(screen.getByRole('button', { name: 'Advanced Settings' }));
const savePatch = async (props) => {
  const button = await screen.findByRole('button', { name: /^Save settings$/ });
  fireEvent.click(button);
  await waitFor(() => expect(props.onSave).toHaveBeenCalled());
  return props.onSave.mock.calls.at(-1)[0];
};

describe('SettingsView — Max tokens per task', () => {
  it('explains the cap without calling the allowance monthly or measured in tokens', () => {
    /* The free allowance refills on its own schedule, not each month, and the
       app shows it as a share left rather than a token count, so the old
       subtitle was wrong on both counts. */
    render(<SettingsView {...baseProps(withBudgets())} />);
    expandAdvanced();
    const subtitle = screen.getByText(/^The most tokens Anton may spend on one request/);
    expect(subtitle).toHaveTextContent('free allowance or balance');
    expect(subtitle.textContent).not.toMatch(/monthly|of the month|measured in/i);
  });

  it('writes the top of the range when "No limit" is ticked', async () => {
    const props = baseProps(withBudgets());
    render(<SettingsView {...props} />);
    expandAdvanced();

    await userEvent.setup().click(noLimitBox());

    const written = (await savePatch(props)).maxTurnTokens;
    expect(written).toBe(String(BUDGET_FIELDS.maxTurnTokens.max));
    expect(Number.isNaN(Number(written))).toBe(false);
  });

  it('shows as ticked when the stored value is already the max', () => {
    render(<SettingsView {...baseProps(withBudgets({ maxTurnTokens: '50000000' }))} />);
    expandAdvanced();
    expect(noLimitBox()).toBeChecked();
  });

  it('restores a real number when "No limit" is unticked, never the max', async () => {
    const props = baseProps(withBudgets({ maxTurnTokens: '50000000' }));
    render(<SettingsView {...props} />);
    expandAdvanced();

    await userEvent.setup().click(noLimitBox());

    const written = (await savePatch(props)).maxTurnTokens;
    // Restoring the max would leave the switch impossible to turn off.
    expect(written).not.toBe(String(BUDGET_FIELDS.maxTurnTokens.max));
    expect(Number(written)).toBeGreaterThanOrEqual(BUDGET_FIELDS.maxTurnTokens.min);
  });

  it('disables the number input while "No limit" is on', () => {
    render(<SettingsView {...baseProps(withBudgets({ maxTurnTokens: '50000000' }))} />);
    expandAdvanced();
    expect(screen.getByLabelText('Max tokens per task')).toBeDisabled();
  });

  it('displays and accepts Max tokens per task in millions, storing the natural count', async () => {
    const props = baseProps(withBudgets({ maxTurnTokens: '1250000' }));
    render(<SettingsView {...props} />);
    expandAdvanced();

    const input = screen.getByLabelText('Max tokens per task');
    expect(input).toHaveValue(1.25); // 1_250_000 tokens, shown as "1.25"

    fireEvent.change(input, { target: { value: '2' } });
    expect((await savePatch(props)).maxTurnTokens).toBe('2000000');
  });

  it('sends the natural token count over the wire, never the millions-scaled display value', async () => {
    // The million-scale display is entirely a BudgetNumberField rendering
    // concern (toDisplayUnits/toNaturalUnits) — settings state, the
    // diff-for-write payload, and the server's max_turn_tokens column must
    // never see anything but the real token count. This is the guard rail
    // that would catch it if that boundary ever leaked.
    const props = baseProps(withBudgets({ maxTurnTokens: '1250000' }));
    render(<SettingsView {...props} />);
    expandAdvanced();

    fireEvent.change(screen.getByLabelText('Max tokens per task'), { target: { value: '2' } });
    const written = (await savePatch(props)).maxTurnTokens;
    expect(written).toBe('2000000'); // NOT '2' — the agent reads real tokens

    const writes = diffSettingsForWrite(
      { maxTurnTokens: written },
      { maxTurnTokens: '1250000' }, // lastFetched, as if freshly loaded from the server
    );
    expect(writes).toEqual({ max_turn_tokens: '2000000' });
  });

  it('reverts to the factory default when the field is cleared and blurred', () => {
    const props = baseProps(withBudgets());
    render(<SettingsView {...props} />);
    expandAdvanced();

    const input = screen.getByLabelText('Max tokens per task');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);

    expect(input).toHaveValue(BUDGET_FIELDS.maxTurnTokens.fallback / 1000000);
  });

  it('reverts Max steps per task and Max auto-continues to default too, on clear + blur', () => {
    const props = baseProps(withBudgets());
    render(<SettingsView {...props} />);
    expandAdvanced();

    const steps = screen.getByLabelText('Max steps per task');
    fireEvent.change(steps, { target: { value: '' } });
    fireEvent.blur(steps);
    expect(steps).toHaveValue(BUDGET_FIELDS.maxToolRounds.fallback);

    const continuations = screen.getByLabelText('Max auto-continues');
    fireEvent.change(continuations, { target: { value: '' } });
    fireEvent.blur(continuations);
    expect(continuations).toHaveValue(BUDGET_FIELDS.maxContinuations.fallback);
  });

  it('hides the field entirely on a server that does not serve the key', () => {
    // The renderer ships OTA and leads the installed server; writing a key an
    // older server rejects 400s the whole multi-key save.
    const { maxTurnTokens, ...older } = withBudgets();
    render(<SettingsView {...baseProps(older)} />);
    expandAdvanced();
    expect(findNoLimit()).toBeUndefined();
    // …while the two budgets that server DOES have stay visible.
    expect(screen.getByLabelText('Max steps per task')).toBeInTheDocument();
  });
});

describe('SettingsView — limits switch', () => {
  const budgetInputs = () => ['Max steps per task', 'Max auto-continues', 'Max tokens per task']
    .map((label) => screen.getByLabelText(label));
  const limitsSwitch = () => screen.getByRole('switch', { name: 'Limit how much a task can do' });

  it('is off by default and the budgets cannot be edited', () => {
    render(<SettingsView {...baseProps(withBudgets({ limitsEnabled: false }))} />);
    expandAdvanced();
    expect(limitsSwitch()).not.toBeChecked();
    for (const input of budgetInputs()) expect(input).toBeDisabled();
    // Base UI's checkbox is a span: disabled shows as data-disabled.
    expect(noLimitBox()).toHaveAttribute('data-disabled');
  });

  it('turning it on saves the switch and makes the budgets editable', async () => {
    const props = baseProps(withBudgets({ limitsEnabled: false }));
    render(<SettingsView {...props} />);
    expandAdvanced();

    await userEvent.setup().click(limitsSwitch());
    for (const input of budgetInputs()) expect(input).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Max steps per task'), { target: { value: '40' } });

    const patch = await savePatch(props);
    expect(patch.limitsEnabled).toBe(true);
    expect(patch.maxToolRounds).toBe('40');
  });

  it('switching on, editing a budget and switching off again saves the switch off', async () => {
    const fetched = withBudgets({ limitsEnabled: false });
    const props = baseProps(fetched);
    render(<SettingsView {...props} />);
    expandAdvanced();

    const user = userEvent.setup();
    await user.click(limitsSwitch());
    fireEvent.change(screen.getByLabelText('Max steps per task'), { target: { value: '80' } });
    await user.click(limitsSwitch());

    const writes = diffSettingsForWrite(await savePatch(props), fetched);
    expect(writes.limits_enabled).toBe('false');
  });

  const served = { maxToolRounds: '300', maxContinuations: '12', maxTurnTokens: '30000000' };
  const saved = { maxToolRounds: '40', maxContinuations: '2', maxTurnTokens: '2000000' };

  it('while off, shows the safety limits in force, not the saved values', () => {
    render(<SettingsView {...baseProps(withBudgets({ ...saved, limitsEnabled: false, budgetDefaults: served }))} />);
    expandAdvanced();
    expect(screen.getByLabelText('Max steps per task')).toHaveValue(300);
    expect(screen.getByLabelText('Max auto-continues')).toHaveValue(12);
    expect(screen.getByLabelText('Max tokens per task')).toHaveValue(30);
    expect(screen.getAllByText('safety limit')).toHaveLength(3);
  });

  it('turning it on shows the saved values, which the off state left untouched', async () => {
    const props = baseProps(withBudgets({ ...saved, limitsEnabled: false, budgetDefaults: served }));
    render(<SettingsView {...props} />);
    expandAdvanced();

    await userEvent.setup().click(limitsSwitch());
    expect(screen.getByLabelText('Max steps per task')).toHaveValue(40);
    expect(screen.getByLabelText('Max auto-continues')).toHaveValue(2);
    expect(screen.getByLabelText('Max tokens per task')).toHaveValue(2);
    expect(screen.queryByText('safety limit')).not.toBeInTheDocument();

    const patch = await savePatch(props);
    expect(patch).toMatchObject({ limitsEnabled: true });
    expect(patch).not.toHaveProperty('maxToolRounds');
    expect(patch).not.toHaveProperty('maxTurnTokens');
  });

  it('while off against a server that sends no safety limits, shows the factory defaults', () => {
    render(<SettingsView {...baseProps(withBudgets({ ...saved, limitsEnabled: false }))} />);
    expandAdvanced();
    expect(screen.getByLabelText('Max steps per task')).toHaveValue(BUDGET_FIELDS.maxToolRounds.fallback);
  });

  it('with it on, the budgets are editable', () => {
    render(<SettingsView {...baseProps(withBudgets({ limitsEnabled: true }))} />);
    expandAdvanced();
    expect(limitsSwitch()).toBeChecked();
    for (const input of budgetInputs()) expect(input).toBeEnabled();
  });

  it('is absent on a server without it, where the budgets apply and stay editable', () => {
    render(<SettingsView {...baseProps(withBudgets())} />);
    expandAdvanced();
    expect(screen.queryByRole('switch', { name: 'Limit how much a task can do' })).not.toBeInTheDocument();
    for (const input of budgetInputs()) expect(input).toBeEnabled();
  });
});

describe('SettingsView — resetting a budget uses the server default', () => {
  // An older sidecar defaults to 50 steps; saving this renderer's own 250 as a
  // "reset" would raise the budget and, on a newer server, opt the user in.
  it('clearing a field saves the served default, not the factory one', async () => {
    const props = baseProps(withBudgets({ maxToolRounds: '40', budgetDefaults: { maxToolRounds: '50' } }));
    render(<SettingsView {...props} />);
    expandAdvanced();

    const steps = screen.getByLabelText('Max steps per task');
    fireEvent.change(steps, { target: { value: '' } });
    fireEvent.blur(steps);

    expect((await savePatch(props)).maxToolRounds).toBe('50');
  });

  it('shows the served default in the hint', () => {
    render(<SettingsView {...baseProps(withBudgets({ budgetDefaults: { maxToolRounds: '50' } }))} />);
    expandAdvanced();
    expect(screen.getByText('default 50')).toBeInTheDocument();
  });

  it('unticking "No limit" with nothing remembered restores the served default', async () => {
    const props = baseProps(withBudgets({
      maxTurnTokens: '50000000', budgetDefaults: { maxTurnTokens: '1250000' },
    }));
    render(<SettingsView {...props} />);
    expandAdvanced();

    await userEvent.setup().click(noLimitBox());
    expect((await savePatch(props)).maxTurnTokens).toBe('1250000');
  });
});

describe('SettingsView — Advanced Settings collapse', () => {
  it('starts collapsed, hiding the budget fields', () => {
    render(<SettingsView {...baseProps(withBudgets())} />);
    expect(screen.queryByLabelText('Max steps per task')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Advanced Settings' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('expands on click, revealing the fields, and collapses again on a second click', () => {
    render(<SettingsView {...baseProps(withBudgets())} />);
    const toggle = screen.getByRole('button', { name: 'Advanced Settings' });

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('Max steps per task')).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByLabelText('Max steps per task')).not.toBeInTheDocument();
  });
});


describe('SettingsView — limits on hosted web', () => {
  // Hosted web turns run in a pod that now receives the switch and the
  // budgets, so they are set here as on desktop. This suite builds with
  // PLATFORM_UI on, so a web host here is the hosted app.
  const onWeb = (fn) => async () => {
    host.isWeb = true;
    try {
      return await fn();
    } finally {
      delete host.isWeb;
    }
  };

  it('shows the switch and the budgets on hosted web, and saves the switch', onWeb(async () => {
    const props = baseProps(withBudgets({ limitsEnabled: false, maxTurnTokens: '1250000' }));
    render(<SettingsView {...props} />);
    expandAdvanced();
    const limitsSwitch = screen.getByRole('switch', { name: 'Limit how much a task can do' });
    for (const label of ['Max steps per task', 'Max auto-continues', 'Max tokens per task']) {
      expect(screen.getByLabelText(label)).toBeInTheDocument();
    }

    await userEvent.setup().click(limitsSwitch);
    const patch = await savePatch(props);
    expect(patch.limitsEnabled).toBe(true);
  }));

  it('still shows them on desktop', () => {
    render(<SettingsView {...baseProps(withBudgets({ limitsEnabled: false, maxTurnTokens: '1250000' }))} />);
    expandAdvanced();
    expect(screen.getByRole('switch', { name: 'Limit how much a task can do' })).toBeInTheDocument();
    for (const label of ['Max steps per task', 'Max auto-continues', 'Max tokens per task']) {
      expect(screen.getByLabelText(label)).toBeInTheDocument();
    }
  });
});
