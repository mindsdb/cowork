// New task in Compare (ENG-5106): the same New task, with two model pickers
// in the model pill's place and a caption line under the box.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import HomeView from './HomeView';
import { __resetDraftsForTests } from '../lib/draftStore';

vi.mock('../api', async (importOriginal) => ({ ...(await importOriginal()), fetchSkills: vi.fn(async () => []) }));

// Base UI pickers are not drivable in happy-dom; a native select stands in.
vi.mock('../components/ModelSelect.jsx', async (importOriginal) => ({
  ...(await importOriginal()),
  default: ({ value, onValueChange, options, ariaLabel }) => (
    <select aria-label={ariaLabel} value={value} onChange={(e) => onValueChange(e.target.value)}>
      <option value="">—</option>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  ),
}));

const models = [{ id: 'kimi', name: 'Kimi' }, { id: 'qwen', name: 'Qwen' }];

const renderHome = (overrides = {}) => {
  const props = {
    onSend: vi.fn(async () => true),
    activeTasks: [],
    onSelectTask: vi.fn(),
    onClearActive: vi.fn(),
    project: { name: 'general' },
    projects: [{ name: 'general' }],
    models,
    onProjectChange: vi.fn(),
    onModelChange: vi.fn(),
    configReady: true,
    serverOnline: true,
    skipIntro: true,
    onPrefill: vi.fn(),
    ...overrides,
  };
  render(<HomeView {...props} />);
  return props;
};

beforeEach(() => {
  window.localStorage.clear();
  __resetDraftsForTests();
});

describe('New task in Compare', () => {
  it('shows two model pickers and the caption, and starts the comparison instead of a task', async () => {
    const onStart = vi.fn(async () => true);
    const props = renderHome({ compare: { onStart } });
    expect(screen.getByText(/Two models do the same task side by side/)).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Choose model' })).toBeNull();

    const user = userEvent.setup();
    await user.type(document.querySelector('textarea'), 'Rank the vendors');
    // Not before both sides have a model.
    await user.keyboard('{Enter}');
    expect(onStart).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Model A'), { target: { value: 'kimi' } });
    fireEvent.change(screen.getByLabelText('Model B'), { target: { value: 'qwen' } });
    fireEvent.click(screen.getByRole('button', { name: 'Swap sides' }));
    await user.click(document.querySelector('textarea'));
    await user.keyboard('{Enter}');
    await waitFor(() => expect(onStart).toHaveBeenCalledTimes(1));
    expect(onStart).toHaveBeenCalledWith({
      text: 'Rank the vendors',
      sides: { a: { model: 'qwen', reasoningEffort: '' }, b: { model: 'kimi', reasoningEffort: '' } },
    });
    expect(props.onSend).not.toHaveBeenCalled();
  });

  const pickBoth = () => {
    fireEvent.change(screen.getByLabelText('Model A'), { target: { value: 'kimi' } });
    fireEvent.change(screen.getByLabelText('Model B'), { target: { value: 'qwen' } });
  };

  it('starts one comparison however many times Enter is pressed while it starts', async () => {
    let finish;
    const onStart = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    renderHome({ compare: { onStart } });
    pickBoth();
    const user = userEvent.setup();
    await user.type(document.querySelector('textarea'), 'Rank the vendors{Enter}');
    await waitFor(() => expect(onStart).toHaveBeenCalledTimes(1));
    await user.keyboard('{Enter}{Enter}');
    expect(onStart).toHaveBeenCalledTimes(1);
    finish(true);
  });

  it('gives the text back when the comparison could not start', async () => {
    const onStart = vi.fn(async () => false);
    const props = renderHome({ compare: { onStart } });
    pickBoth();
    const user = userEvent.setup();
    await user.type(document.querySelector('textarea'), 'Rank the vendors{Enter}');
    await waitFor(() => expect(props.onPrefill).toHaveBeenCalledWith('Rank the vendors'));
  });

  it('is plain New task outside Compare', () => {
    renderHome();
    expect(screen.queryByText(/Two models do the same task side by side/)).toBeNull();
    expect(screen.queryByLabelText('Model A')).toBeNull();
  });
});
