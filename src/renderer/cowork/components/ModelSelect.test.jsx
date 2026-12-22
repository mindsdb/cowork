import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { act, render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const hostSpies = vi.hoisted(() => ({ openExternal: vi.fn() }));
const accountMock = vi.hoisted(() => ({ user: { orgId: 'org-1', sub: 'u1' } }));
vi.mock('../hooks/useAccountUser', () => ({ useAccountUser: () => accountMock.user }));
vi.mock('../../platform/host', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, host: { ...actual.host, openExternal: hostSpies.openExternal } };
});

const analyticsSpies = vi.hoisted(() => ({ trackBillingOpened: vi.fn() }));
vi.mock('../lib/analytics', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, trackBillingOpened: analyticsSpies.trackBillingOpened };
});

import { ModelSelect } from './ModelSelect';
import { host } from '../../platform/host';
import { MINDS_BILLING_URL, MINDS_ADD_FUNDS_URL, consoleUrlFor } from '../../lib/mindsUrls';

// Console links name the session's organization and account (ENG-4333).
const forOrg = (url) => consoleUrlFor(url, { organizationId: 'org-1', subject: 'u1' });
import { HubUsageContext } from '../lib/hubUsageContext';
import { buildModelPickerOptions } from '../lib/modelPickerOptions';

const OPTIONS = [
  { value: 'mindshub_air', label: 'MindsHub Air' },
  { value: 'gpt-codex', label: 'GPT 5.3 Codex' },
  { value: 'sonnet', label: 'Claude Sonnet 5' },
  { value: 'opus', label: 'Claude Opus 5', tag: 'Needs credits' },
  { value: '__custom__', label: 'Other…', pin: 'bottom' },
];

function Harness({ initial = 'mindshub_air', options = OPTIONS, ...rest }) {
  const onValueChange = rest.onValueChange || vi.fn();
  return <ModelSelect value={initial} onValueChange={onValueChange} options={options} {...rest} />;
}

describe('ModelSelect', () => {
  it('shows a "latest" note on the row but only the bare name on the closed trigger', async () => {
    const user = userEvent.setup();
    const options = buildModelPickerOptions([
      { id: 'sonnet', name: 'Claude Sonnet' },
      { id: 'sonnet-5-5', name: 'Claude Sonnet 5.5' },
    ], { modelFamilies: { sonnet: 'sonnet', 'sonnet-5-5': 'sonnet' } });
    render(<Harness initial="sonnet" options={options} />);
    const trigger = screen.getByRole('combobox');
    expect(trigger).toHaveTextContent('Claude Sonnet');
    expect(trigger).not.toHaveTextContent('latest');
    await user.click(trigger);
    expect(await screen.findByRole('option', { name: 'Claude Sonnet (latest)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Claude Sonnet 5.5' })).toBeInTheDocument();
  });

  it('shows the selected model label on the closed trigger', () => {
    render(<Harness />);
    expect(screen.getByRole('combobox')).toHaveTextContent('MindsHub Air');
  });

  it('shrinks the mindshub mark\'s height to its true aspect ratio, keeping the same width as every icon', () => {
    // Regression: squeezing the bear's markedly-wide viewBox (517x287) into
    // the same size x size box as every square provider mark letterboxed it
    // (empty vertical padding to fit the width), unbalancing the glyph
    // within its box in a way translateY nudging can't actually fix — the
    // padding itself is what's asymmetric, not the glyph's position. Widening
    // the box instead (rather than shrinking its height) was tried and
    // rejected — it grew the icon's footprint next to the fixed flex gap,
    // making the gap to the label look oversized. See ProviderIcon.test.jsx
    // for the full measure/aspect-ratio/no-manual-nudge coverage.
    render(<Harness />); // default initial = 'mindshub_air'
    const svg = screen.getByRole('combobox').querySelector('svg');
    expect(svg).toHaveAttribute('width', '15'); // same footprint as every other icon
    expect(Number(svg.getAttribute('height'))).toBeLessThan(15);
  });

  it('applies no manual nudge to the trigger\'s icon — auto-centering handles alignment', () => {
    // ProviderIcon measures every mark's true ink bounding box and crops to
    // it, so the trigger no longer needs (or passes) a blanket nudgeY.
    render(<Harness />);
    const svg = screen.getByRole('combobox').querySelector('svg');
    expect(svg.style.transform).toBe('');
  });

  it('opens on click with provider group headers and a focused search input', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('combobox'));

    expect(screen.getByText('MindsHub')).toBeInTheDocument();
    expect(screen.getByText('OpenAI')).toBeInTheDocument();
    expect(screen.getByText('Anthropic')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Claude Sonnet 5' })).toBeInTheDocument();
    // Base UI moves focus into the popup input a tick after it opens.
    await waitFor(() => expect(screen.getByLabelText('Search models')).toHaveFocus());
  });

  it('can identify the open model menu without adding text to the closed trigger', async () => {
    const user = userEvent.setup();
    render(<Harness menuLabel="Model" ariaLabel="Choose model" />);

    expect(screen.getByRole('combobox', { name: 'Choose model' })).not.toHaveTextContent('Model');
    await user.click(screen.getByRole('combobox', { name: 'Choose model' }));

    expect(screen.getByText('Model')).toBeInTheDocument();
  });

  it('marks the current model as selected', async () => {
    const user = userEvent.setup();
    render(<Harness initial="sonnet" />);

    await user.click(screen.getByRole('combobox'));

    expect(screen.getByRole('option', { name: 'Claude Sonnet 5' }))
      .toHaveAttribute('aria-selected', 'true');
  });

  it('fires onValueChange with the picked id string, not the item object', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<Harness onValueChange={onValueChange} />);

    await user.click(screen.getByRole('combobox'));
    await user.click(screen.getByRole('option', { name: 'GPT 5.3 Codex' }));

    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenCalledWith('gpt-codex');
  });

  // A tag alone does not close a row off — only `disabled` does. Both option
  // builders now pair the "Needs credits" tag with `disabled` + `locked`, and
  // the two tests below that one cover what happens then. This one pins the
  // primitive: an option carrying a tag and nothing else still selects.
  it('fires onValueChange for a tagged option that is not disabled', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<Harness onValueChange={onValueChange} />);

    await user.click(screen.getByRole('combobox'));
    const row = screen.getByRole('option', { name: /Claude Opus 5/ });
    expect(row).toHaveTextContent('Needs credits');
    await user.click(row);

    expect(onValueChange).toHaveBeenCalledWith('opus');
  });

  it('still matches a tagged model when searching its bare name', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('combobox'));
    await user.keyboard('opus');

    expect(screen.getByRole('option', { name: /Claude Opus 5/ })).toBeInTheDocument();
  });

  it('filters across every group and hides groups with no matches', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('combobox'));
    await user.keyboard('sonnet');

    expect(screen.getByRole('option', { name: 'Claude Sonnet 5' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'GPT 5.3 Codex' })).not.toBeInTheDocument();
    expect(screen.getByText('Anthropic')).toBeInTheDocument();
    expect(screen.queryByText('OpenAI')).not.toBeInTheDocument();
  });

  it('matches on the raw id as well as the label', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('combobox'));
    await user.keyboard('gpt-codex');

    expect(screen.getByRole('option', { name: 'GPT 5.3 Codex' })).toBeInTheDocument();
  });

  it('shows the no-results message when nothing matches', async () => {
    const user = userEvent.setup();
    render(<Harness options={OPTIONS.filter((o) => !o.pin)} />);

    await user.click(screen.getByRole('combobox'));
    await user.keyboard('zzzz');

    expect(screen.getByText('No models found')).toBeInTheDocument();
    expect(screen.queryAllByRole('option')).toHaveLength(0);
  });

  it('keeps pinned entries visible while searching (Other… escape hatch)', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('combobox'));
    await user.keyboard('zzzz');

    expect(screen.getByRole('option', { name: 'Other…' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Claude Sonnet 5' })).not.toBeInTheDocument();
  });

  it('renders pinned entries without a group header', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('combobox'));

    expect(screen.getByRole('option', { name: 'Other…' })).toBeInTheDocument();
    expect(screen.queryByText('Other')).not.toBeInTheDocument();
  });

  it('renders a row tag as its own pill, which the search does not match', async () => {
    const user = userEvent.setup();
    render(<Harness initial="sonnet" options={[
      { value: 'sonnet', label: 'Claude Sonnet 5' },
      { value: 'sonnet-4-5', label: 'Claude Sonnet 4.5', tag: 'Needs credits' },
    ]} />);

    await user.click(screen.getByRole('combobox'));
    expect(screen.getByText('Needs credits')).toBeInTheDocument();

    // The pill is not part of what the filter reads, so a marker can't stand in for
    // a model name: typing one matches nothing rather than every tagged row.
    await user.keyboard('credits');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
  });

  it('keeps a row tag off the closed trigger', () => {
    // The trigger is fixed-width and renders the selected label verbatim, which is
    // why the marker is a row pill and never a label suffix.
    render(<Harness initial="sonnet" options={[{ value: 'sonnet', label: 'Claude Sonnet 5', tag: 'Needs credits' }]} />);
    expect(screen.getByRole('combobox')).toHaveTextContent('Claude Sonnet 5');
    expect(screen.getByRole('combobox')).not.toHaveTextContent('Needs credits');
  });

  it('still shows a label on the trigger when the value is missing from options', () => {
    render(<Harness initial="ghost-model" />);
    expect(screen.getByRole('combobox')).toHaveTextContent('ghost-model');
  });

  it('shows the placeholder when no value is selected', () => {
    render(<Harness initial="" placeholder="Select model" />);
    expect(screen.getByRole('combobox')).toHaveTextContent('Select model');
  });
});

// A locked row is disabled, so the row itself stops being a click target. The
// button this attaches is then the only thing on it that leads anywhere, and
// both pickers get it from here rather than each building their own.
describe('ModelSelect — the route to credits on a locked row', () => {
  const LOCKED = [
    { value: 'mindshub_air', label: 'MindsHub Air' },
    { value: 'opus', label: 'Claude Opus 5', tag: 'Needs credits', disabled: true, locked: true },
  ];

  it('puts an Add credits button on a locked row and opens billing from it', async () => {
    const user = userEvent.setup();
    hostSpies.openExternal.mockClear();
    analyticsSpies.trackBillingOpened.mockClear();
    const onValueChange = vi.fn();
    render(<Harness options={LOCKED} onValueChange={onValueChange} />);

    await user.click(screen.getByRole('combobox'));
    const row = screen.getByRole('option', { name: /Claude Opus 5/ });
    await user.click(within(row).getByRole('button', { name: 'Add credits' }));

    expect(hostSpies.openExternal).toHaveBeenCalledWith(forOrg(MINDS_BILLING_URL));
    // Its own trigger, distinct from the no-credits notice and the top-up hint,
    // so the three are not read as one in the funnel.
    expect(analyticsSpies.trackBillingOpened).toHaveBeenCalledWith('locked_model_row');
    // Holds because the row is disabled, NOT because of the button's
    // stopPropagation — strip that and this still passes.
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it('sends a billing owner straight to the add-credits dialog', async () => {
    const user = userEvent.setup();
    hostSpies.openExternal.mockClear();
    render(
      <HubUsageContext.Provider value={{ usage: { isBillingOwner: true }, providerType: 'minds-cloud', refresh: () => {} }}>
        <Harness options={LOCKED} />
      </HubUsageContext.Provider>,
    );

    await user.click(screen.getByRole('combobox'));
    const row = screen.getByRole('option', { name: /Claude Opus 5/ });
    await user.click(within(row).getByRole('button', { name: 'Add credits' }));

    expect(hostSpies.openExternal).toHaveBeenCalledWith(forOrg(MINDS_ADD_FUNDS_URL));
  });

  it('sends a member to the billing page, where the dialog would be one they cannot submit', async () => {
    const user = userEvent.setup();
    hostSpies.openExternal.mockClear();
    render(
      <HubUsageContext.Provider value={{ usage: { isBillingOwner: false }, providerType: 'minds-cloud', refresh: () => {} }}>
        <Harness options={LOCKED} />
      </HubUsageContext.Provider>,
    );

    await user.click(screen.getByRole('combobox'));
    const row = screen.getByRole('option', { name: /Claude Opus 5/ });
    await user.click(within(row).getByRole('button', { name: 'Add credits' }));

    expect(hostSpies.openExternal).toHaveBeenCalledWith(forOrg(MINDS_BILLING_URL));
  });

  it('inside the mobile app, shows a locked model as unavailable without a billing action', async () => {
    const user = userEvent.setup();
    host.isMobileShell = true;
    try {
      render(<Harness options={LOCKED} />);

      await user.click(screen.getByRole('combobox'));
      const row = screen.getByRole('option', { name: /Claude Opus 5/ });
      expect(within(row).getByText('Unavailable')).toBeInTheDocument();
      expect(within(row).queryByRole('button', { name: 'Add credits' })).toBeNull();
    } finally {
      host.isMobileShell = false;
    }
  });

  it('leaves an affordable row without one', async () => {
    const user = userEvent.setup();
    render(<Harness options={LOCKED} />);

    await user.click(screen.getByRole('combobox'));
    const row = screen.getByRole('option', { name: 'MindsHub Air' });
    expect(within(row).queryByRole('button', { name: 'Add credits' })).toBeNull();
  });

  // Model Router carries its own action and is never locked; this pins that a
  // call site's action is never silently replaced if that ever changes.
  it('does not overwrite an action the call site already set', async () => {
    const user = userEvent.setup();
    render(<Harness options={[
      { value: 'opus', label: 'Claude Opus 5', disabled: true, locked: true,
        action: <button type="button">Router Settings</button> },
    ]} initial="opus" />);

    await user.click(screen.getByRole('combobox'));
    const row = screen.getByRole('option', { name: /Claude Opus 5/ });
    expect(within(row).getByRole('button', { name: 'Router Settings' })).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Add credits' })).toBeNull();
  });
});

/* A budget-stopped row is closed off too, and credits do not lift a budget. */
describe('ModelSelect: a row a spent budget stops offers no credits', () => {
  const OPTIONS = buildModelPickerOptions([
    { id: 'mindshub_air', name: 'MindsHub Air' },
    { id: 'opus', name: 'Claude Opus 5' },
  ], {
    modelEnabled: { mindshub_air: true, opus: false },
    modelDisabledReasons: { opus: 'budget_exceeded' },
  });

  it('tags the row Budget reached, explains it on hover, and attaches no Add credits button', async () => {
    const user = userEvent.setup();
    render(<Harness options={OPTIONS} />);

    await user.click(screen.getByRole('combobox'));
    const row = screen.getByRole('option', { name: /Claude Opus 5/ });
    expect(row).toHaveTextContent('Budget reached');
    expect(row).not.toHaveTextContent('Needs credits');
    expect(row).toHaveAttribute('title', "A budget covering this model is used up. An administrator can raise it in Budgets.");
    expect(row).toHaveAttribute('aria-disabled', 'true');
    expect(within(row).queryByRole('button', { name: 'Add credits' })).toBeNull();
  });
});

/* A row an org admin's model rule blocks is closed off like a locked one, but
   money cannot open it, so it must not carry the route to credits. Fed the
   real builder's output: a builder that marked the row `locked` would hand it
   the button here. */
describe('ModelSelect: a restricted row offers no credits', () => {
  const OPTIONS = buildModelPickerOptions([
    { id: 'mindshub_air', name: 'MindsHub Air' },
    { id: 'opus', name: 'Claude Opus 5' },
    { id: 'fable', name: 'Claude Fable 5' },
  ], {
    modelEnabled: { mindshub_air: true, opus: false, fable: false },
    modelDisabledReasons: { opus: 'model_restricted', fable: 'wallet_empty' },
  });

  it('tags the restricted row, explains it on hover, and attaches no Add credits button', async () => {
    const user = userEvent.setup();
    render(<Harness options={OPTIONS} />);

    await user.click(screen.getByRole('combobox'));
    const restricted = screen.getByRole('option', { name: /Claude Opus 5/ });
    expect(restricted).toHaveTextContent('Restricted');
    expect(restricted).not.toHaveTextContent('Needs credits');
    expect(restricted).toHaveAttribute('title', 'An admin in your organization restricted this model.');
    expect(restricted).toHaveAttribute('aria-disabled', 'true');
    expect(within(restricted).queryByRole('button', { name: 'Add credits' })).toBeNull();
  });

  it('still puts Add credits on a row the wallet closes', async () => {
    const user = userEvent.setup();
    render(<Harness options={OPTIONS} />);

    await user.click(screen.getByRole('combobox'));
    const walletRow = screen.getByRole('option', { name: /Claude Fable 5/ });
    expect(walletRow).toHaveTextContent('Needs credits');
    expect(within(walletRow).getByRole('button', { name: 'Add credits' })).toBeInTheDocument();
  });
});

// The reasoning-effort footer (ENG-1940) — a row inside this same popup,
// below the model list, replacing the old sibling EffortSelect pill.
describe('ModelSelect — reasoning-effort footer (ENG-1940)', () => {
  const MODEL_EFFORTS = {
    sonnet: { efforts: ['low', 'medium', 'high'], default: 'medium' },
    opus: { efforts: ['low', 'high'], default: 'high' },
  };

  it('renders no footer at all for a model with no modelEfforts entry', async () => {
    const user = userEvent.setup();
    render(<Harness initial="mindshub_air" modelEfforts={MODEL_EFFORTS} effort="" onEffortChange={vi.fn()} />);

    await user.click(screen.getByRole('combobox'));

    expect(screen.queryByText('Effort')).not.toBeInTheDocument();
  });

  it('shows the resolved effort label in the footer for a model with an entry', async () => {
    const user = userEvent.setup();
    render(<Harness initial="sonnet" modelEfforts={MODEL_EFFORTS} effort="high" onEffortChange={vi.fn()} />);

    await user.click(screen.getByRole('combobox'));

    const footerRow = screen.getByText('Effort').parentElement;
    expect(within(footerRow).getByText('High')).toBeInTheDocument();
  });

  it('falls back to the entry default when the current value is not one of the model\'s options', async () => {
    const user = userEvent.setup();
    render(<Harness initial="sonnet" modelEfforts={MODEL_EFFORTS} effort="ultra" onEffortChange={vi.fn()} />);

    await user.click(screen.getByRole('combobox'));

    const footerRow = screen.getByText('Effort').parentElement;
    expect(within(footerRow).getByText('Medium')).toBeInTheDocument();
  });

  it('opens a flyout on hover showing every level with a checkmark on the current value and a Default tag on the model default', async () => {
    const user = userEvent.setup();
    // Current effort ("high") deliberately differs from sonnet's own
    // default ("medium") so the checkmark and the "Default" tag land on
    // two different rows, pinning that they're independent signals.
    render(<Harness initial="sonnet" modelEfforts={MODEL_EFFORTS} effort="high" onEffortChange={vi.fn()} />);

    await user.click(screen.getByRole('combobox'));
    fireEvent.mouseEnter(screen.getByText('Effort').closest('button'));

    const panel = screen.getByText(/Higher effort means more thorough responses/).parentElement;
    const lowRow = within(panel).getByText('Low').closest('button');
    const mediumRow = within(panel).getByText('Medium').closest('button');
    const highRow = within(panel).getByText('High').closest('button');

    expect(within(mediumRow).getByText('Default')).toBeInTheDocument();
    expect(within(highRow).queryByText('Default')).toBeNull();
    expect(within(lowRow).queryByText('Default')).toBeNull();
    // The checkmark (a bare svg, no text) lands only on the current value.
    expect(highRow.querySelector('svg')).toBeTruthy();
    expect(mediumRow.querySelector('svg')).toBeFalsy();
    expect(lowRow.querySelector('svg')).toBeFalsy();
  });

  it('clicking a level fires onEffortChange and closes the flyout and the model popup', async () => {
    const user = userEvent.setup();
    const onEffortChange = vi.fn();
    render(<Harness initial="sonnet" modelEfforts={MODEL_EFFORTS} effort="medium" onEffortChange={onEffortChange} />);

    await user.click(screen.getByRole('combobox'));
    fireEvent.mouseEnter(screen.getByText('Effort').closest('button'));
    const panel = screen.getByText(/Higher effort means more thorough responses/).parentElement;
    const highRow = within(panel).getByText('High').closest('button');
    await user.click(highRow);

    expect(onEffortChange).toHaveBeenCalledWith('high');
    // Both the flyout and the parent model popup are gone.
    expect(screen.queryByText(/Higher effort means more thorough responses/)).not.toBeInTheDocument();
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
  });

  it('does not render the footer at all when no model is selected', async () => {
    const user = userEvent.setup();
    render(<Harness initial="" modelEfforts={MODEL_EFFORTS} effort="" onEffortChange={vi.fn()} />);

    await user.click(screen.getByRole('combobox'));

    expect(screen.queryByText('Effort')).not.toBeInTheDocument();
  });

  it('does not open the flyout without a hover — the footer renders closed', async () => {
    const user = userEvent.setup();
    render(<Harness initial="sonnet" modelEfforts={MODEL_EFFORTS} effort="" onEffortChange={vi.fn()} />);

    await user.click(screen.getByRole('combobox'));

    expect(screen.getByText('Effort')).toBeInTheDocument();
    expect(screen.queryByText(/Higher effort means more thorough responses/)).not.toBeInTheDocument();
  });

  // Base UI's Combobox closes the whole popup unconditionally on picking an
  // item (AriaCombobox: setSelectedValue then setOpen(false, {reason:
  // 'item-press'})) — ModelSelect vetoes that close specifically when the
  // picked model has effort options, so the menu stays put and the Effort
  // footer appears in place. A real stateful parent is required so these
  // exercise the actual pick-then-close flow, not just presentation with a
  // value already in place.
  function StatefulHarness({ initial, ...rest }) {
    const [value, setValue] = useState(initial);
    return <Harness initial={value} onValueChange={setValue} {...rest} />;
  }

  it('clicking a model row with effort options keeps the popup open with the footer shown (flyout stays closed)', async () => {
    const user = userEvent.setup();
    render(<StatefulHarness initial="mindshub_air" modelEfforts={MODEL_EFFORTS} effort="" onEffortChange={vi.fn()} />);

    await user.click(screen.getByRole('combobox'));
    await user.click(screen.getByRole('option', { name: 'Claude Sonnet 5' }));

    // Still open: the list is still there, and the footer has appeared —
    // but its flyout has NOT opened by itself (hover does that).
    expect(screen.getByRole('option', { name: 'Claude Sonnet 5' })).toBeInTheDocument();
    expect(screen.getByText('Effort')).toBeInTheDocument();
    expect(screen.queryByText(/Higher effort means more thorough responses/)).not.toBeInTheDocument();
  });

  it('picking a no-effort model with the footer up fades the footer out, then closes the popup', async () => {
    // The exit choreography (FOOTER_EXIT_MS): watching the row leave teaches
    // WHY it's gone — this model has no effort levels — where an instant
    // close would just look like the footer vanished with the popup.
    const user = userEvent.setup();
    render(<StatefulHarness initial="sonnet" modelEfforts={MODEL_EFFORTS} effort="" onEffortChange={vi.fn()} />);

    await user.click(screen.getByRole('combobox'));
    expect(screen.getByText('Effort')).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'MindsHub Air' }));

    // Immediately after the pick: still open, outgoing footer still visible
    // (playing its fade-out).
    expect(screen.getByRole('option', { name: 'MindsHub Air' })).toBeInTheDocument();
    expect(screen.getByText('Effort')).toBeInTheDocument();

    // Then the popup closes on its own.
    await waitFor(() => expect(screen.queryByRole('option')).not.toBeInTheDocument());
  });

  it('picking a no-effort model with no footer showing closes the popup immediately', async () => {
    const user = userEvent.setup();
    // gpt-codex has no modelEfforts entry either — no footer at open, so no
    // exit to play; the pick closes the popup as it always did.
    render(<StatefulHarness initial="gpt-codex" modelEfforts={MODEL_EFFORTS} effort="" onEffortChange={vi.fn()} />);

    await user.click(screen.getByRole('combobox'));
    expect(screen.queryByText('Effort')).not.toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'MindsHub Air' }));

    expect(screen.queryByRole('option')).not.toBeInTheDocument();
  });

  it('relabels the trigger immediately on an effort-model pick, while the popup stays open', async () => {
    // An earlier iteration froze the trigger until close (to keep the
    // anchored popup from being dragged sideways by the pill resizing) —
    // that read as the pick not registering: the list showed the new model
    // checked while the pill still named the old one. The pill now updates
    // live; the popup holds still via disableAnchorTracking instead, and
    // the pill's own resize is animated (not assertable in jsdom, where
    // offsetWidth is always 0 and the FLIP effect no-ops).
    const user = userEvent.setup();
    // ariaLabel disambiguates the trigger from the open popup's search input,
    // which Base UI also exposes with role="combobox".
    render(
      <StatefulHarness
        initial="mindshub_air"
        modelEfforts={MODEL_EFFORTS}
        effort=""
        onEffortChange={vi.fn()}
        ariaLabel="Choose model"
      />,
    );

    await user.click(screen.getByRole('combobox', { name: 'Choose model' }));
    await user.click(screen.getByRole('option', { name: 'Claude Sonnet 5' }));

    // Popup vetoed open — and the trigger already reads the NEW model.
    expect(screen.getByRole('option', { name: 'Claude Sonnet 5' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Choose model' })).toHaveTextContent('Claude Sonnet 5');
    expect(screen.getByRole('combobox', { name: 'Choose model' })).not.toHaveTextContent('MindsHub Air');
  });

  it('appends the effort label to the trigger, muted, whenever one is explicitly picked — the model default included', () => {
    // Keying visibility on "differs from the default" instead read as broken
    // in practice: the live catalog's reasoning models all default to "high",
    // so explicitly choosing High displayed nothing and the pick looked like
    // it hadn't taken.
    const { rerender } = render(
      <Harness initial="sonnet" modelEfforts={MODEL_EFFORTS} effort="high" onEffortChange={vi.fn()} />,
    );
    expect(screen.getByRole('combobox')).toHaveTextContent('Claude Sonnet 5 · High');

    rerender(
      <Harness initial="sonnet" modelEfforts={MODEL_EFFORTS} effort="medium" onEffortChange={vi.fn()} />,
    );
    // "medium" IS sonnet's own default — an explicit pick still shows.
    expect(screen.getByRole('combobox')).toHaveTextContent('Claude Sonnet 5 · Medium');
  });

  it('shows just the model name while no effort has been explicitly picked', () => {
    // effort='' — resolution silently falls back to the model's default, but
    // an untouched setting doesn't clutter the trigger.
    render(<Harness initial="sonnet" modelEfforts={MODEL_EFFORTS} effort="" onEffortChange={vi.fn()} />);
    expect(screen.getByRole('combobox')).toHaveTextContent('Claude Sonnet 5');
    expect(screen.getByRole('combobox')).not.toHaveTextContent('·');
  });

  it('drops the trigger suffix when the picked effort is not valid for the current model', () => {
    // e.g. the pick was made on another model whose levels differ — resolution
    // falls back to this model's default, and the suffix hides rather than
    // naming a level that won't be sent.
    render(<Harness initial="opus" modelEfforts={MODEL_EFFORTS} effort="medium" onEffortChange={vi.fn()} />);
    expect(screen.getByRole('combobox')).toHaveTextContent('Claude Opus 5');
    expect(screen.getByRole('combobox')).not.toHaveTextContent('·');
  });

  it('shows just the model name when modelEfforts was not passed at all (regression)', () => {
    render(<Harness initial="sonnet" effort="high" />);
    expect(screen.getByRole('combobox')).toHaveTextContent('Claude Sonnet 5');
  });
});

describe('ModelSelect: the Auto router row', () => {
  const options = buildModelPickerOptions([
    { id: 'sonnet', name: 'Claude Sonnet 5' },
    { id: 'mindshub_air', name: 'MindsHub Air' },
    { id: 'auto', name: 'Auto' },
  ], { modelProviders: { sonnet: 'anthropic', auto: 'mindshub' }, routerModels: ['auto'] });

  it('lists Auto first under MindsHub, with an info icon and a screen-reader description', async () => {
    const user = userEvent.setup();
    render(<Harness initial="sonnet" options={options} />);
    await user.click(screen.getByRole('combobox'));
    const row = screen.getAllByRole('option')[0];
    expect(row).toHaveTextContent('Auto');
    expect(row).not.toHaveAttribute('title');
    expect(within(row).getByTestId('combobox-item-info')).toBeInTheDocument();
    expect(row).toHaveAttribute('aria-description', 'Picks the best model for each task');
  });

  it('shows the MindsHub mark on the trigger and no effort footer', async () => {
    const user = userEvent.setup();
    render(<Harness initial="auto" options={options} modelEfforts={{ sonnet: { efforts: ['low', 'high'] } }} />);
    // The mindshub mark is the one wider than tall (see the aspect-ratio test above).
    const svg = screen.getByRole('combobox').querySelector('svg');
    expect(Number(svg.getAttribute('height'))).toBeLessThan(15);
    await user.click(screen.getByRole('combobox'));
    expect(screen.queryByText('Effort')).not.toBeInTheDocument();
  });
});

describe("ModelSelect: the trigger label's width glide", () => {
  /* happy-dom lays nothing out, so each label's width here is 7 px a
     letter, or the inline width the glide pinned on it. */
  function measured() {
    return vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function width() {
      return this.style.width ? parseFloat(this.style.width) : (this.textContent ?? '').length * 7;
    });
  }

  it('drops the pinned width on its own timer when no animation frame ever runs', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const width = measured();
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0);
    try {
      const { rerender } = render(<Harness initial="mindshub_air" />);
      rerender(<Harness initial="sonnet" />);
      const label = screen.getByText('Claude Sonnet 5');
      /* The glide starts from the old label's width. */
      expect(label.style.width).toBe(`${'MindsHub Air'.length * 7}px`);
      act(() => { vi.advanceTimersByTime(260); });
      expect(label.style.width).toBe('');
      expect(label.getAttribute('style') ?? '').not.toMatch(/width/);
    } finally {
      frame.mockRestore();
      width.mockRestore();
      vi.useRealTimers();
    }
  });

  it('skips the glide in a hidden window, as at a relaunch, and leaves no inline width', () => {
    const width = measured();
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      const { rerender } = render(<Harness initial="mindshub_air" />);
      rerender(<Harness initial="sonnet" />);
      expect(screen.getByText('Claude Sonnet 5').getAttribute('style') ?? '').not.toMatch(/width/);
    } finally {
      hidden.mockRestore();
      frame.mockRestore();
      width.mockRestore();
    }
  });

  it('measures a new label at its own width when the text changes again mid-glide', () => {
    const width = measured();
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0);
    try {
      const { rerender } = render(<Harness initial="mindshub_air" />);
      rerender(<Harness initial="sonnet" />);
      rerender(<Harness initial="gpt-codex" />);
      rerender(<Harness initial="mindshub_air" />);
      /* The last glide starts from GPT 5.3 Codex's own width, which the run
         before it measured after the first glide's pinned width came off. */
      expect(screen.getByText('MindsHub Air').style.width).toBe(`${'GPT 5.3 Codex'.length * 7}px`);
    } finally {
      frame.mockRestore();
      width.mockRestore();
    }
  });
});
