import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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

it("draws a labeled button in Send's place that follows canSend and runs onSend, as Enter does", async () => {
  const onSend = vi.fn();
  const canSend = vi.fn(() => true);
  const { rerender } = render(<Composer {...props} onSend={onSend} canSend={canSend} sendLabel="Start the coordinator" />);
  expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Start the coordinator' }));
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  expect(onSend).toHaveBeenCalledWith('');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'What waits on me?' } });
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));
  expect(onSend).toHaveBeenLastCalledWith('What waits on me?');

  canSend.mockReturnValue(false);
  rerender(<Composer {...props} onSend={onSend} canSend={canSend} sendLabel="Start the coordinator" />);
  expect(screen.getByRole('button', { name: 'Start the coordinator' })).toBeDisabled();

  rerender(<Composer {...props} onSend={onSend} canSend={canSend} />);
  expect(screen.queryByRole('button', { name: 'Start the coordinator' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
});

it('runs the labeled button on Enter only with text in the box: an empty box starts from a click alone', async () => {
  const onSend = vi.fn();
  render(<Composer {...props} onSend={onSend} canSend={() => true} sendLabel="Start the coordinator" />);
  const box = screen.getByRole('textbox');
  fireEvent.keyDown(box, { key: 'Enter' });
  fireEvent.keyDown(box, { key: 'Enter', metaKey: true });
  fireEvent.change(box, { target: { value: '   ' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  await Promise.resolve();
  expect(onSend).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Start the coordinator' }));
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
});
