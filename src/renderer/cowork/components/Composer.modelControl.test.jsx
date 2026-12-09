import { render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

/* vitest builds with the platform UI on; a self-hosted web build has it off. */
const deployment = vi.hoisted(() => ({ PLATFORM_UI: true }));
vi.mock('../../lib/deployment', () => deployment);

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, fetchSkills: vi.fn(async () => ({ skills: [] })) };
});

import Composer from './Composer';

const model = { id: 'configured-model', name: 'Configured model' };
const props = {
  onSend: vi.fn(),
  projects: [],
  models: [model],
  model,
  modelMeta: { modelEfforts: { [model.id]: { efforts: ['low', 'medium', 'high'], default: 'medium' } } },
  effort: 'high',
  onModelChange: vi.fn(),
  onEffortChange: vi.fn(),
};

it("draws an agent's own picks in place of the model and effort pickers", () => {
  const { rerender } = render(<Composer {...props} />);
  expect(screen.getByRole('combobox', { name: 'Choose model' })).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'Reasoning effort' })).toBeInTheDocument();

  rerender(<Composer {...props} modelControl={<button type="button">Claude · your sign-in</button>} />);
  expect(screen.getByRole('button', { name: 'Claude · your sign-in' })).toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: 'Choose model' })).not.toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: 'Reasoning effort' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
});

afterEach(() => {
  deployment.PLATFORM_UI = true;
  document.head.querySelectorAll('meta[name^="cowork-model-"]').forEach((node) => node.remove());
});

it("leaves out the operator's effort picker too, on a self-hosted build with the operator's picker on", () => {
  deployment.PLATFORM_UI = false;
  document.head.append(
    Object.assign(document.createElement('meta'), { name: 'cowork-model-picker', content: 'open' }),
    Object.assign(document.createElement('meta'), {
      name: 'cowork-model-efforts', content: JSON.stringify({ models: { [model.id]: ['low', 'high'] }, operatorDefault: ['low'] }),
    }),
  );
  const { rerender } = render(<Composer {...props} />);
  expect(screen.getByRole('combobox', { name: 'Reasoning effort' })).toBeInTheDocument();

  rerender(<Composer {...props} modelControl={<button type="button">Claude · your sign-in</button>} />);
  expect(screen.getByRole('button', { name: 'Claude · your sign-in' })).toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: 'Reasoning effort' })).not.toBeInTheDocument();
});
