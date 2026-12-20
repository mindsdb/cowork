import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/deployment', () => ({ PLATFORM_UI: true }));

import { ModelEffortPicker } from './ModelEffortPicker';
import { MODEL_ROUTER } from '../lib/modelCatalog';

const auto = { id: 'auto', name: 'Auto' };
const astra = { id: 'gpt-6-astra', name: 'GPT-6 Astra' };
const air = { id: 'mindshub_air', name: 'MindsHub Air' };
const meta = {
  modelEnabled: { [air.id]: true, [astra.id]: true, [auto.id]: true },
  modelProviders: { [air.id]: 'openai', [astra.id]: 'openai', [auto.id]: 'mindshub' },
  routerModels: [auto.id],
};

describe('Auto in the artifact bar picker', () => {
  it('is the first option, ahead of Model Router', async () => {
    render(<ModelEffortPicker models={[astra, air, auto]} modelMeta={meta} model={MODEL_ROUTER} onModelChange={vi.fn()} />);
    await userEvent.setup().click(screen.getByRole('combobox', { name: 'Choose model' }));
    const rows = screen.getAllByRole('option');
    expect(rows[0]).toHaveTextContent(/^Auto$/);
    expect(rows[1]).toHaveTextContent('Model Router');
    expect(rows[2]).toHaveTextContent('MindsHub Air');
  });
});
