import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, onTestFinished, vi } from 'vitest';

const { pickCodeFolder } = vi.hoisted(() => ({
  pickCodeFolder: vi.fn(async () => ({ ok: true, path: 'C:\\work\\shared' })),
}));

vi.mock('../../platform/host', () => ({
  // Console links read the signed-in account (useConsoleLink).
  getAccessToken: () => Promise.resolve(null),
  host: {
    getPlatform: () => 'darwin',
    pickCodeFolder,
  },
}));

vi.mock('./api', async (importOriginal) => {
  const original = await importOriginal<typeof import('./api')>();
  return {
    ...original,
    codingApi: {
      platformStatus: vi.fn(),
      setupWindowsSandbox: vi.fn(),
    },
  };
});

import { RuntimeControlsModal } from './RuntimeControlsModal';


it('reuses the shared model picker and applies additional local folders', async () => {
  const user = userEvent.setup();
  const onApply = vi.fn(async () => {});
  render(
    <RuntimeControlsModal
      open
      sessionId="task-1"
      value={{
        model: 'fable',
        permission_mode: 'supervised',
        reasoning_effort: 'high',
        service_tier: 'standard',
        personality: 'pragmatic',
        network_access: false,
        web_search: false,
        additional_dirs: [],
      }}
      models={[{ id: 'fable', name: 'Claude Fable 5' }, { id: 'codex', name: 'GPT Codex' }]}
      modelMeta={{
        modelProviders: { fable: 'anthropic', codex: 'openai' },
        modelFamilies: { fable: 'fable', codex: 'codex' },
        modelEnabled: { fable: true, codex: true },
      }}
      busy={false}
      onClose={vi.fn()}
      onApply={onApply}
    />,
  );

  expect(screen.getByRole('combobox', { name: 'Task model' })).toHaveTextContent('Claude Fable 5');
  await user.click(screen.getByRole('button', { name: 'Add folder' }));
  expect(await screen.findByText('C:\\work\\shared')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(onApply).toHaveBeenCalledWith(expect.objectContaining({
    model: 'fable',
    additional_dirs: ['C:\\work\\shared'],
  })));
});


it('keeps a failed update actionable inside the modal', async () => {
  const user = userEvent.setup();
  const originalScrollIntoView = Element.prototype.scrollIntoView;
  const scrollIntoView = vi.fn();
  Element.prototype.scrollIntoView = scrollIntoView;
  onTestFinished(() => { Element.prototype.scrollIntoView = originalScrollIntoView; });
  render(
    <RuntimeControlsModal
      open
      sessionId="task-1"
      value={{
        model: 'fable', permission_mode: 'supervised', reasoning_effort: 'high',
        service_tier: 'standard', personality: 'pragmatic', network_access: false,
        web_search: false, additional_dirs: [],
      }}
      models={[{ id: 'fable', name: 'Claude Fable 5' }]}
      modelMeta={{ modelProviders: {}, modelFamilies: {}, modelEnabled: {} }}
      busy={false}
      onClose={vi.fn()}
      onApply={vi.fn(async () => { throw new Error('Wait for the active turn to finish before changing task controls'); })}
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Apply' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent("Couldn't apply task settings");
  expect(alert).toHaveTextContent('Wait for the active turn to finish before changing task controls');
  // The form scrolls inside the modal, so the error is scrolled into view.
  expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  expect(screen.getByRole('combobox', { name: 'Task model' })).toHaveTextContent('Claude Fable 5');
});


const gptAndKimi = {
  models: [{ id: 'gpt', name: 'GPT 5.6 Sol' }, { id: 'kimi-k3', name: 'Kimi K3' }],
  modelMeta: {
    modelProviders: { gpt: 'openai', 'kimi-k3': 'moonshot' },
    modelEfforts: { gpt: { efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' } },
  },
};


it('sends no effort when switching to a model that advertises no levels', async () => {
  const user = userEvent.setup();
  const onApply = vi.fn(async () => {});
  render(
    <RuntimeControlsModal
      open
      sessionId="task-1"
      value={{
        model: 'gpt', permission_mode: 'supervised', reasoning_effort: 'max',
        service_tier: 'standard', personality: 'pragmatic', network_access: false,
        web_search: false, additional_dirs: [],
      }}
      {...gptAndKimi}
      busy={false}
      onClose={vi.fn()}
      onApply={onApply}
    />,
  );

  await user.click(screen.getByRole('combobox', { name: 'Task model' }));
  await user.click(screen.getByRole('option', { name: /Kimi K3/ }));
  expect(screen.queryByRole('combobox', { name: 'Reasoning effort' })).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ model: 'kimi-k3', reasoning_effort: null })));
});


it('sends no effort for a no-levels task that still stores one from an earlier model', async () => {
  const user = userEvent.setup();
  const onApply = vi.fn(async () => {});
  render(
    <RuntimeControlsModal
      open
      sessionId="task-1"
      value={{
        model: 'kimi-k3', permission_mode: 'supervised', reasoning_effort: 'max',
        service_tier: 'standard', personality: 'pragmatic', network_access: false,
        web_search: false, additional_dirs: [],
      }}
      {...gptAndKimi}
      busy={false}
      onClose={vi.fn()}
      onApply={onApply}
    />,
  );

  await user.click(screen.getByRole('switch', { name: 'Web search' }));
  await user.click(screen.getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(onApply).toHaveBeenCalledWith(expect.objectContaining({
    model: 'kimi-k3', reasoning_effort: null, web_search: true,
  })));
});


it('keeps web search off for Windows Local even with a stale saved preference', async () => {
  const user = userEvent.setup();
  const onApply = vi.fn(async () => {});
  render(
    <RuntimeControlsModal
      open
      windowsLocal
      sessionId="task-1"
      value={{
        model: 'gpt', permission_mode: 'supervised', reasoning_effort: null,
        service_tier: 'standard', personality: 'pragmatic', network_access: false,
        web_search: true, additional_dirs: [],
      }}
      {...gptAndKimi}
      busy={false}
      onClose={vi.fn()}
      onApply={onApply}
    />,
  );
  const search = screen.getByRole('switch', { name: 'Web search' });
  expect(search).toHaveAttribute('aria-disabled', 'true');
  expect(search).not.toBeChecked();
  await user.click(screen.getByRole('button', { name: 'Apply' }));
  expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ web_search: false }));
});


it('switches network access and web search separately', async () => {
  const user = userEvent.setup();
  const onApply = vi.fn(async () => {});
  render(
    <RuntimeControlsModal
      open
      sessionId="task-1"
      value={{
        model: 'gpt', permission_mode: 'supervised', reasoning_effort: null,
        service_tier: 'standard', personality: 'pragmatic', network_access: true,
        web_search: true, additional_dirs: [],
      }}
      {...gptAndKimi}
      busy={false}
      onClose={vi.fn()}
      onApply={onApply}
    />,
  );
  const network = screen.getByRole('switch', { name: 'Network access' });
  const search = screen.getByRole('switch', { name: 'Web search' });

  await user.click(network);
  expect(network).not.toBeChecked();
  expect(search).toBeChecked();
  await user.click(search);
  await user.click(search);
  expect(network).not.toBeChecked();

  await user.click(screen.getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ network_access: false, web_search: true })));
});


it('keeps the stored effort when the task model is missing from the catalog', async () => {
  const user = userEvent.setup();
  const onApply = vi.fn(async () => {});
  render(
    <RuntimeControlsModal
      open
      sessionId="task-1"
      value={{
        model: 'retired-model', permission_mode: 'supervised', reasoning_effort: 'max',
        service_tier: 'standard', personality: 'pragmatic', network_access: false,
        web_search: false, additional_dirs: [],
      }}
      {...gptAndKimi}
      busy={false}
      onClose={vi.fn()}
      onApply={onApply}
    />,
  );

  await user.click(screen.getByRole('switch', { name: 'Web search' }));
  await user.click(screen.getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(onApply).toHaveBeenCalledWith(expect.objectContaining({
    model: 'retired-model', reasoning_effort: 'max', web_search: true,
  })));
});


it('keeps the stored effort before the model catalog loads', async () => {
  const user = userEvent.setup();
  const onApply = vi.fn(async () => {});
  render(
    <RuntimeControlsModal
      open
      sessionId="task-1"
      value={{
        model: 'gpt', permission_mode: 'supervised', reasoning_effort: 'max',
        service_tier: 'standard', personality: 'pragmatic', network_access: false,
        web_search: false, additional_dirs: [],
      }}
      models={[]}
      modelMeta={{}}
      busy={false}
      onClose={vi.fn()}
      onApply={onApply}
    />,
  );

  await user.click(screen.getByRole('switch', { name: 'Web search' }));
  await user.click(screen.getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(onApply).toHaveBeenCalledWith(expect.objectContaining({
    model: 'gpt', reasoning_effort: 'max', web_search: true,
  })));
});


it('offers the effort levels of the model in hand and moves to the new default when the model lacks the current level', async () => {
  const user = userEvent.setup();
  const onApply = vi.fn(async () => {});
  render(
    <RuntimeControlsModal
      open
      sessionId="task-1"
      value={{
        model: 'fable', permission_mode: 'supervised', reasoning_effort: 'max',
        service_tier: 'standard', personality: 'pragmatic', network_access: false,
        web_search: false, additional_dirs: [],
      }}
      models={[{ id: 'fable', name: 'Claude Fable 5' }, { id: 'gemini', name: 'Gemini 3.1 Pro' }]}
      modelMeta={{
        modelProviders: { fable: 'anthropic', gemini: 'google' },
        modelEfforts: {
          fable: { efforts: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'high' },
          gemini: { efforts: ['low', 'medium', 'high'], default: 'high' },
        },
      }}
      busy={false}
      onClose={vi.fn()}
      onApply={onApply}
    />,
  );

  const effort = screen.getByRole('combobox', { name: 'Reasoning effort' });
  expect(effort).toHaveTextContent('Max');
  await user.click(effort);
  expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['Low', 'Medium', 'HighModel default', 'Xhigh', 'Max']);
  await user.keyboard('{Escape}');

  await user.click(screen.getByRole('combobox', { name: 'Task model' }));
  await user.click(screen.getByRole('option', { name: /Gemini/ }));
  expect(effort).toHaveTextContent('High');

  await user.click(screen.getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ model: 'gemini', reasoning_effort: 'high' })));
});


it('hides the effort field for a model that advertises no levels', () => {
  render(
    <RuntimeControlsModal
      open
      sessionId="task-1"
      value={{
        model: 'haiku', permission_mode: 'supervised', reasoning_effort: null,
        service_tier: 'standard', personality: 'pragmatic', network_access: false,
        web_search: false, additional_dirs: [],
      }}
      models={[{ id: 'haiku', name: 'Claude Haiku' }]}
      modelMeta={{ modelProviders: { haiku: 'anthropic' }, modelEfforts: {} }}
      busy={false}
      onClose={vi.fn()}
      onApply={vi.fn()}
    />,
  );

  expect(screen.getByRole('combobox', { name: 'Task model' })).toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: 'Reasoning effort' })).toBeNull();
});


it('keeps the draft editable but blocks Apply while a turn is active', async () => {
  const user = userEvent.setup();
  const onApply = vi.fn(async () => {});
  const props = {
    open: true,
    sessionId: 'task-1',
    value: {
      model: 'fable',
      permission_mode: 'supervised' as const,
      reasoning_effort: 'high',
      service_tier: 'standard' as const,
      personality: 'pragmatic' as const,
      network_access: false,
      web_search: false,
      additional_dirs: [],
    },
    models: [{ id: 'fable', name: 'Claude Fable 5' }],
    modelMeta: { modelProviders: { fable: 'anthropic' }, modelFamilies: { fable: 'fable' }, modelEnabled: { fable: true } },
    busy: false,
    onClose: vi.fn(),
    onApply,
  };
  const { rerender } = render(<RuntimeControlsModal {...props} applyBlockedReason="Changes can be applied after the current turn finishes" />);

  const apply = screen.getByRole('button', { name: 'Apply' });
  expect(apply).toBeDisabled();
  // The hint must sit on a hoverable wrapper: `.btn:disabled` sets
  // pointer-events: none, so a hint on the button itself never shows.
  await user.hover(apply.parentElement!);
  expect(await screen.findByText('Changes can be applied after the current turn finishes')).toBeInTheDocument();
  await user.unhover(apply.parentElement!);
  await user.click(screen.getByRole('switch', { name: 'Web search' }));
  expect(screen.getByRole('switch', { name: 'Web search' })).toBeChecked();

  rerender(<RuntimeControlsModal {...props} />);
  const enabledApply = screen.getByRole('button', { name: 'Apply' });
  expect(enabledApply).toBeEnabled();
  expect(screen.queryByText('Changes can be applied after the current turn finishes')).not.toBeInTheDocument();
  await user.click(enabledApply);
  expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ web_search: true }));
});

it('re-checks model availability when the model picker opens', async () => {
  const user = userEvent.setup();
  const onRefresh = vi.fn(async () => {});
  render(
    <RuntimeControlsModal
      open
      sessionId="task-1"
      value={{
        model: 'fable',
        permission_mode: 'supervised',
        reasoning_effort: 'high',
        service_tier: 'standard',
        personality: 'pragmatic',
        network_access: false,
        web_search: false,
        additional_dirs: [],
      }}
      models={[{ id: 'fable', name: 'Claude Fable 5' }]}
      modelMeta={{ modelEnabled: { fable: true }, onRefresh }}
      busy={false}
      onClose={vi.fn()}
      onApply={vi.fn(async () => {})}
    />,
  );

  await user.click(screen.getByRole('combobox', { name: 'Task model' }));
  expect(onRefresh).toHaveBeenCalledTimes(1);
});
