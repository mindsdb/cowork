import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/deployment', () => ({ PLATFORM_UI: true }));
vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, fetchSkills: vi.fn(async () => ({ skills: [] })) };
});
// The harness pill renders on desktop only.
vi.mock('../../platform/host', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    factoryLaunch: { ...actual.factoryLaunch, supportsHostedClaude: () => true },
    host: { ...actual.host, isWeb: false, detectClaudeCode: vi.fn(async () => ({ installed: true, path: '/usr/local/bin/claude' })) },
  };
});

import Composer from './Composer';
import { MODEL_ROUTER } from '../lib/modelCatalog';

// MindsHub's smart router `auto`: a model id the server lists like any other.
const auto = { id: 'auto', name: 'Auto' };
const astra = { id: 'gpt-6-astra', name: 'GPT-6 Astra' };
const air = { id: 'mindshub_air', name: 'MindsHub Air' };
const meta = {
  modelEnabled: { [air.id]: true, [astra.id]: true, [auto.id]: true },
  modelProviders: { [air.id]: 'openai', [astra.id]: 'openai', [auto.id]: 'mindshub' },
  routerModels: [auto.id],
  modelEfforts: { [astra.id]: { efforts: ['low', 'medium', 'high'], default: 'high' } },
};

function renderComposer(props = {}) {
  return render(<Composer
    onSend={vi.fn()}
    projects={[]}
    models={[astra, air, auto]}
    model={MODEL_ROUTER}
    modelMeta={meta}
    onModelChange={vi.fn()}
    onEffortChange={vi.fn()}
    onOpenSettings={vi.fn()}
    {...props}
  />);
}

const pill = () => screen.getByRole('combobox', { name: 'Choose model' });

// The composer's Agents menu picks the harness (ChatHarnessMenu).
async function pickClaude(user) {
  await user.click(await screen.findByRole('button', { name: 'Agents Anton' }));
  const menu = await screen.findByRole('menu', { name: /Who runs/ });
  await user.click(within(menu).getByRole('menuitemradio', { name: /^Claude\b/ }));
}

describe('Auto in the composer picker', () => {
  it('is the first option, ahead of Model Router, each with an info icon', async () => {
    renderComposer();
    await userEvent.setup().click(pill());
    const rows = screen.getAllByRole('option');
    expect(rows[0]).toHaveTextContent(/^Auto$/);
    expect(within(rows[0]).getByTestId('combobox-item-info')).toBeInTheDocument();
    expect(rows[0]).toHaveAttribute('aria-description', 'Picks the best model for each task');
    expect(rows[1]).toHaveTextContent('Model Router');
    expect(within(rows[1]).getByTestId('combobox-item-info')).toBeInTheDocument();
    expect(rows[2]).toHaveTextContent('MindsHub Air');
    expect(rows[2]).not.toHaveAttribute('aria-description');
  });

  it('shows no effort for Auto, which has no levels', () => {
    const { unmount } = renderComposer({ model: astra, effort: 'high' });
    expect(screen.getByRole('combobox', { name: 'Reasoning effort' })).toBeInTheDocument();
    unmount();
    renderComposer({ model: auto, effort: 'high' });
    expect(pill()).toHaveTextContent(/^Auto$/);
    expect(screen.queryByRole('combobox', { name: 'Reasoning effort' })).not.toBeInTheDocument();
  });
});

describe('Auto under the Claude Code harness', () => {
  it('is hidden, since Claude Code runs one fixed model', async () => {
    const user = userEvent.setup();
    renderComposer({ model: astra, codingModeEnabled: true });
    await pickClaude(user);
    await user.click(pill());
    expect(screen.queryByRole('option', { name: 'Auto' })).toBeNull();
    expect(screen.getByRole('option', { name: 'GPT-6 Astra' })).toBeInTheDocument();
  });

  it('swaps a picked Auto for the Coding model default', async () => {
    const user = userEvent.setup();
    const onModelChange = vi.fn();
    renderComposer({ model: auto, codingModeEnabled: true, onModelChange, codingModelDefault: astra.id });
    await pickClaude(user);
    expect(onModelChange).toHaveBeenCalledWith({ id: astra.id, name: 'GPT-6 Astra' });
  });

  it('falls back to the first fixed model when Auto is the saved Coding model', async () => {
    const user = userEvent.setup();
    const onModelChange = vi.fn();
    renderComposer({ model: auto, codingModeEnabled: true, onModelChange, codingModelDefault: auto.id });
    await pickClaude(user);
    expect(onModelChange).not.toHaveBeenCalledWith(expect.objectContaining({ id: auto.id }));
    expect(onModelChange).toHaveBeenCalledWith({ id: astra.id, name: 'GPT-6 Astra' });
  });
});
