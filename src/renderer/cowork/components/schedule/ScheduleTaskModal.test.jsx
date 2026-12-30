import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ScheduleTaskModal from './ScheduleTaskModal';

const PROJECTS = [{ id: 'proj-metrics', name: 'Metrics', path: '/work/metrics' }];

function renderModal(props = {}) {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(
    <ScheduleTaskModal
      open
      onClose={onClose}
      onSubmit={onSubmit}
      projects={PROJECTS}
      agentLabel="Anton"
      {...props}
    />,
  );
  return { onSubmit, onClose };
}

const prompt = (value) => fireEvent.change(screen.getByPlaceholderText(/Ask Anton/i), { target: { value } });
const pick = async (select, name) => {
  const user = userEvent.setup();
  await user.click(screen.getByRole('combobox', { name: select }));
  await user.click(screen.getByRole('option', { name }));
};

describe('ScheduleTaskModal — what, then when', () => {
  it('keeps the prompt editable when no projects list is supplied', () => {
    renderModal({ projects: undefined });
    prompt('Summarize the week');
    expect(screen.getByPlaceholderText(/Ask Anton/i)).toHaveValue('Summarize the week');
  });

  it('focuses the prompt and brings its error into view on every rejected attempt', async () => {
    const original = Element.prototype.scrollIntoView;
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      const { onSubmit } = renderModal();
      expect(screen.getByLabelText(/What should Anton do/)).toHaveFocus();
      fireEvent.click(screen.getByRole('button', { name: /^Schedule$/ }));
      const message = await screen.findByText(/Tell Anton what to do/);
      expect(onSubmit).not.toHaveBeenCalled();
      // The message ends a body that scrolls, so it is brought into view.
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' }));
      expect(scrollIntoView.mock.contexts[0]).toContainElement(message);

      scrollIntoView.mockClear();
      fireEvent.click(screen.getByRole('button', { name: /^Schedule$/ }));
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' }));
      expect(scrollIntoView.mock.contexts[0]).toContainElement(message);
      expect(onSubmit).not.toHaveBeenCalled();
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('reads the schedule back with its time zone and next runs, and sends the first of them', async () => {
    const { onSubmit } = renderModal();
    prompt('summarize the day');
    await pick('How often', 'Every weekday');
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '09:00' } });
    expect(screen.getByText(/^Every weekday at 9:00.*UTC$/)).toBeInTheDocument();
    expect(screen.getByText(/^Next runs: /)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Schedule$/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const [payload, id, options] = onSubmit.mock.calls[0];
    expect(payload).toMatchObject({ prompt: 'summarize the day', cadence: 'weekdays', project_id: null });
    const first = new Date(payload.next_run_at);
    expect([first.getUTCHours(), first.getUTCMinutes()]).toEqual([9, 0]);
    expect(first.getUTCDay()).toBeGreaterThanOrEqual(1);
    expect(first.getUTCDay()).toBeLessThanOrEqual(5);
    expect(first.getTime()).toBeGreaterThan(Date.now());
    expect('enabled' in payload).toBe(false);
    expect(id).toBeNull();
    expect(options).toEqual({ runOnce: false });
  });

  it('offers days of the week only for weekly, and sends the chosen ones', async () => {
    const { onSubmit } = renderModal();
    prompt('weekly report');
    expect(screen.queryByRole('group', { name: 'Days of the week' })).toBeNull();
    await pick('How often', 'Every week');
    const days = screen.getByRole('group', { name: 'Days of the week' });
    // Today's weekday starts on; turn every day off, then pick Mon and Thu.
    for (const button of days.querySelectorAll('button[aria-pressed="true"]')) fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: /^Schedule$/ }));
    expect(await screen.findByText(/Pick at least one day of the week/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Thursday' }));
    fireEvent.click(screen.getByRole('button', { name: 'Monday' }));
    expect(screen.getByText(/^Every Monday and Thursday at/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Schedule$/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const [payload] = onSubmit.mock.calls[0];
    expect(payload).toMatchObject({ cadence: 'weekly', recurrence: { days: ['mon', 'thu'] } });
    expect([1, 4]).toContain(new Date(payload.next_run_at).getUTCDay());
  });

  it('sends a monthly weekday of the month', async () => {
    const { onSubmit } = renderModal();
    prompt('month-end close');
    await pick('How often', 'Every month');
    await pick('Which day of the month', 'Last');
    await pick('Day of the week', 'Friday');
    expect(screen.getByText(/^Every month on the last Friday at/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Schedule$/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const [payload] = onSubmit.mock.calls[0];
    expect(payload).toMatchObject({ cadence: 'monthly', recurrence: { week: -1, weekday: 'fri' } });
    const first = new Date(payload.next_run_at);
    expect(first.getUTCDay()).toBe(5);
    expect(first.getUTCDate() + 7).toBeGreaterThan(new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate());
  });

  it('opens a saved monthly task on its day of the month', async () => {
    renderModal({
      task: {
        id: 's1', title: 'Rent', prompt: 'pay rent', cadence: 'monthly', timezone: 'UTC',
        nextRunAt: '2030-01-01T09:00:00Z', recurrence: { monthDay: 1 },
      },
    });
    expect(screen.getByText(/^Every month on day 1 at 9:00/)).toBeInTheDocument();
  });

  it('refuses a one-off time that has passed', async () => {
    const { onSubmit } = renderModal();
    prompt('do the thing');
    await pick('How often', 'Once');
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2020-01-01' } });
    expect(screen.getByText(/That time has passed/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Schedule$/ }));
    expect(await screen.findByText(/Pick a time in the future/)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('saves and runs once when asked', async () => {
    const { onSubmit } = renderModal();
    prompt('try it now');
    fireEvent.click(screen.getByRole('button', { name: 'Save and run once' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][2]).toEqual({ runOnce: true });
  });

  it('turns a one-off that already ran back on when it gets a new time', async () => {
    const next = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    const task = {
      id: 's1', title: 'Once', prompt: 'do it', cadence: 'once', state: 'done', enabled: false,
      nextRunAt: next.toISOString(),
    };
    const { onSubmit } = renderModal({ task });
    fireEvent.click(screen.getByRole('button', { name: /Save changes/i }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ enabled: true });
  });

  it('leaves a paused one-off paused when its time changes', async () => {
    const next = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    const task = {
      id: 's1', title: 'Once', prompt: 'do it', cadence: 'once', state: 'paused', enabled: false,
      nextRunAt: next.toISOString(),
    };
    const { onSubmit } = renderModal({ task });
    fireEvent.click(screen.getByRole('button', { name: /Save changes/i }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty('enabled');
  });

  it('has no pause switch; pausing lives on the task', () => {
    renderModal();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  // ENG-1255: the server keys the project by id (a UUID). Edit hydrates the
  // Project control from `task.projectId` and submits `project_id`.
  it('edit mode hydrates cadence, day, time and project, and submits project_id', async () => {
    const next = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    next.setUTCHours(14, 30, 0, 0);
    const task = {
      id: 's1', title: 'Weekly', prompt: 'summarize', cadence: 'weekly',
      nextRunAt: next.toISOString(), projectId: 'proj-metrics', enabled: false,
    };
    const { onSubmit } = renderModal({ task });

    expect(screen.getByRole('combobox', { name: 'Project' })).toHaveTextContent('Metrics');
    expect(screen.getByLabelText('Time')).toHaveValue('14:30');
    expect(screen.getByText(new RegExp(`^Every ${next.toLocaleDateString(undefined, { weekday: 'long', timeZone: 'UTC' })} at`))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save and run once' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Save changes/i }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const [payload, id] = onSubmit.mock.calls[0];
    expect(id).toBe('s1');
    expect(payload.project_id).toBe('proj-metrics');
    expect(new Date(payload.next_run_at).getTime()).toBe(next.getTime());
  });

  // Regression (ENG-1246): the "No project" catch-all must display its label
  // (not the "Select…" placeholder).
  it('defaults to "No project"', () => {
    renderModal();
    expect(screen.getByRole('combobox', { name: 'Project' })).toHaveTextContent('No project');
  });

  // Regression (ENG-1245): the edit form owns no destructive Delete.
  it('edit-mode footer has no Delete and exactly one Cancel', () => {
    renderModal({ task: {
      id: 's1', title: 'Weekly', prompt: 'summarize', cadence: 'weekly',
      nextRunAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), enabled: true,
    } });
    expect(screen.queryByRole('button', { name: /^Delete$/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: /^Cancel$/ })).toHaveLength(1);
  });

  it('keeps what happens when a task misses its time behind an info button by When', () => {
    renderModal();
    expect(screen.getByRole('button', { name: 'If the server is down at this time' })).toBeInTheDocument();
    expect(screen.queryByText(/runs once when it’s back/)).not.toBeInTheDocument();
  });
});

describe('ScheduleTaskModal — model', () => {
  const MODELS = [{ id: 'claude-fast', name: 'Claude Fast' }, { id: 'claude-deep', name: 'Claude Deep' }];
  const submitted = async (onSubmit, button = /^Schedule$/) => {
    fireEvent.click(screen.getByRole('button', { name: button }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    return onSubmit.mock.calls[0][0];
  };

  it('runs on the account default unless a model is picked', async () => {
    const { onSubmit } = renderModal({ models: MODELS });
    prompt('check status');
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Account default');
    expect((await submitted(onSubmit)).model).toBe('default');
  });

  it('sends the model picked', async () => {
    const { onSubmit } = renderModal({ models: MODELS });
    prompt('check status');
    await pick('Model', /Claude Deep/);
    expect((await submitted(onSubmit)).model).toBe('claude-deep');
  });

  it('keeps a pinned model the catalog no longer lists, and can clear it back to the default', async () => {
    const task = { id: 's1', prompt: 'check status', cadence: 'daily', model: 'claude-retired' };
    const { onSubmit } = renderModal({ models: MODELS, task });
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('claude-retired');
    await pick('Model', /Account default/);
    expect((await submitted(onSubmit, /Save changes/i)).model).toBe('default');
  });
});

describe('ScheduleTaskModal — connections', () => {
  const CONNECTORS = [
    { engine: 'gmail', name: 'Work mail', display_name: 'Gmail' },
    { engine: 'hubspot', name: 'CRM' },
  ];
  const submitted = async (onSubmit, button = /^Schedule$/) => {
    fireEvent.click(screen.getByRole('button', { name: button }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    return onSubmit.mock.calls[0][0];
  };

  const openList = () => userEvent.setup().click(screen.getByRole('button', { name: 'Change' }));

  it('sums up the connections until asked to change them', async () => {
    renderModal({ connectors: CONNECTORS });
    expect(screen.getByText('All 2 connections')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /Gmail/ })).not.toBeInTheDocument();
    await openList();
    await userEvent.setup().click(screen.getByRole('checkbox', { name: /Hubspot/ }));
    expect(screen.getByText('1 of 2 connections')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.getByText('1 of 2 connections')).toBeInTheDocument();
  });

  it('tells your own database from a shared one with the same name', async () => {
    const own = { engine: 'postgres', name: 'Sales', datasourceId: 80 };
    const shared = { engine: 'postgres', name: 'Sales', datasourceId: 69, sharedWithYou: true };
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    renderModal({ connectors: [own, shared] });
    await openList();

    const [ownBox, sharedBox] = screen.getAllByRole('checkbox', { name: /Sales/ });
    expect(ownBox).not.toHaveAccessibleName(/Shared with you/);
    expect(sharedBox).toHaveAccessibleName(/Shared with you/);
    expect(warn.mock.calls.some(([message]) => String(message).includes('same key'))).toBe(false);
    warn.mockRestore();
  });

  it('uses the singular when the only connection is disabled', async () => {
    renderModal({ connectors: [CONNECTORS[0]] });
    await openList();
    await userEvent.setup().click(screen.getByRole('checkbox', { name: /Gmail/ }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.getByText('0 of 1 connection')).toBeInTheDocument();
  });

  it('uses every connection unless one is left out', async () => {
    const { onSubmit } = renderModal({ connectors: CONNECTORS });
    prompt('send the digest');
    await openList();
    expect(screen.getByRole('checkbox', { name: /Gmail/ })).toBeChecked();
    expect((await submitted(onSubmit)).disabled_connections).toEqual([]);
  });

  it('sends the connections left out', async () => {
    const { onSubmit } = renderModal({ connectors: CONNECTORS });
    prompt('send the digest');
    await openList();
    await userEvent.setup().click(screen.getByRole('checkbox', { name: /Hubspot/ }));
    expect((await submitted(onSubmit)).disabled_connections).toEqual([{ engine: 'hubspot', name: 'CRM' }]);
  });

  it('starts an edit from the task’s left-out connections, and can give one back', async () => {
    const task = { id: 's1', prompt: 'digest', cadence: 'daily', disabledConnections: [{ engine: 'gmail', name: 'Work mail' }] };
    const { onSubmit } = renderModal({ connectors: CONNECTORS, task });
    expect(screen.getByText('1 of 2 connections')).toBeInTheDocument();
    await openList();
    const mail = screen.getByRole('checkbox', { name: /Gmail/ });
    expect(mail).not.toBeChecked();
    await userEvent.setup().click(mail);
    expect((await submitted(onSubmit, /Save changes/i)).disabled_connections).toEqual([]);
  });

  it('shows no connections field without any connections', () => {
    renderModal();
    expect(screen.queryByText('Connections')).not.toBeInTheDocument();
  });

  it('keeps a renamed datasource excluded when editing', async () => {
    const task = {
      id: 's1', prompt: 'digest', cadence: 'daily',
      disabledConnections: [{ engine: 'postgres', name: 'Primary', datasource_id: 12 }],
    };
    const { onSubmit } = renderModal({
      task, connectors: [{ engine: 'postgres', name: 'Renamed', datasourceId: 12 }],
    });
    await openList();
    expect(screen.getByRole('checkbox', { name: /Renamed/ })).not.toBeChecked();
    expect((await submitted(onSubmit, /Save changes/i)).disabled_connections).toEqual(task.disabledConnections);
  });
});

describe('ScheduleTaskModal — started from a chat', () => {
  it('opens with the prompt filled in and the chat’s project picked, and saves it as a new schedule', async () => {
    const { onSubmit } = renderModal({ initial: { prompt: 'Find open grants for my NGO' }, defaultProjectPath: '/work/metrics' });
    expect(screen.getByLabelText(/What should Anton do/)).toHaveValue('Find open grants for my NGO');
    fireEvent.click(screen.getByRole('button', { name: /^Schedule$/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const [payload, id] = onSubmit.mock.calls[0];
    expect(payload).toMatchObject({ prompt: 'Find open grants for my NGO', project_id: 'proj-metrics' });
    expect(id).toBeNull();
  });

  it('opens empty without a starting prompt', () => {
    renderModal({ initial: null });
    expect(screen.getByLabelText(/What should Anton do/)).toHaveValue('');
  });
});

describe('ScheduleTaskModal — while a save is out', () => {
  it('disables both ways to submit and says it is saving', () => {
    const { onSubmit } = renderModal({ initial: { prompt: 'Find open grants for my NGO' }, busy: true });
    const saving = screen.getByRole('button', { name: 'Saving…' });
    const runOnce = screen.getByRole('button', { name: 'Save and run once' });
    expect(saving).toBeDisabled();
    expect(runOnce).toBeDisabled();
    fireEvent.click(saving);
    fireEvent.click(runOnce);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
