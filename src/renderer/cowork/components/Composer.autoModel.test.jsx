import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/deployment', () => ({ PLATFORM_UI: true }));
vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, fetchSkills: vi.fn(async () => ({ skills: [] })) };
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

describe('Auto in the composer picker', () => {
  it('is the first model in the MindsHub section, right after Model Router, with a description', async () => {
    renderComposer();
    await userEvent.setup().click(pill());
    const rows = screen.getAllByRole('option');
    expect(rows[0]).toHaveTextContent('Model Router');
    expect(rows[1]).toHaveTextContent(/^Auto$/);
    expect(rows[1]).toHaveAttribute('title', 'Picks the best model for each task');
    expect(rows[1]).toHaveAttribute('aria-description', 'Picks the best model for each task');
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
