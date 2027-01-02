import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const spies = vi.hoisted(() => ({
  validateSettings: vi.fn(async () => ({ ok: true })),
  fetchRecommendedModels: vi.fn(async () => ({})),
}));
const codeMode = vi.hoisted(() => ({ on: false }));
vi.mock('../../code/codeModeAccess', async (importOriginal) => ({
  ...(await importOriginal()),
  useCodeModeAccess: () => ({ available: codeMode.on, enabled: codeMode.on, setEnabled: vi.fn() }),
}));
vi.mock('../../code/api', () => ({
  codingApi: { engines: vi.fn(async () => []), terminalShells: vi.fn(async () => ({ items: [{ id: 'auto', label: 'Automatic' }] })) },
}));

vi.mock('../../api', () => ({
  fetchHealth: vi.fn(async () => ({})),
  validateSettings: spies.validateSettings,
  fetchRecommendedModels: spies.fetchRecommendedModels,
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

import { useEffect, useState } from 'react';
import SettingsView from './SettingsView';
import { trackSettingsOpened, trackSettingsSectionViewed, trackSettingsChanged } from '../../lib/analytics';

afterEach(() => {
  vi.useRealTimers();
});

// ENG-3200: edits write straight into App-level `settings`, which outlives the
// Settings modal. A save the server rejected (a Member changing org-only
// budgets → 403) left the edits there, so reopening snapshotted them as
// "Saved" until a hard reload.

const SERVER = { maxToolRounds: '50', maxContinuations: '5', maxTurnTokens: '1250000' };

function Harness({ onSave, latest: latestRef, initial = SERVER, onAppearancePreview, refresh: refreshRef }) {
  const [settings, setSettings] = useState(initial);
  const [open, setOpen] = useState(true);
  const [section, setSection] = useState('agent');
  const save = async (patch) => {
    const result = await onSave(patch);
    setSettings((prev) => ({ ...prev, ...(result?.settings || patch) }));
    return result;
  };
  useEffect(() => {
    latestRef.current = settings;
    // Stands in for App.refreshData merging a settings read into App state.
    if (refreshRef) refreshRef.current = (data) => setSettings((prev) => ({ ...prev, ...data }));
  });
  return (
    <>
      <button type="button" onClick={() => setOpen((o) => !o)}>toggle</button>
      {open && (
        <SettingsView
          settings={settings}
          setSetting={(k, v) => setSettings((prev) => ({ ...prev, [k]: v }))}
          onSave={save}
          onAppearancePreview={onAppearancePreview}
          theme="dark" onThemeChange={vi.fn()}
          skin="default" onSkinChange={vi.fn()}
          customTheme={{}} onCustomThemeChange={vi.fn()}
          agentLabel="Anton"
          serverOnline
          section={section}
          onSectionChange={setSection}
        />
      )}
    </>
  );
}

// "Max auto-continues": 5 → 9.
const editBudget = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Advanced Settings' }));
  fireEvent.change(screen.getAllByRole('spinbutton')[1], { target: { value: '9' } });
};
const clickSave = () => fireEvent.click(screen.getByRole('button', { name: /^Save settings$/ }));
const reopen = () => {
  fireEvent.click(screen.getByRole('button', { name: 'toggle' }));
  fireEvent.click(screen.getByRole('button', { name: 'toggle' }));
};
const typeChars = (input, text) => {
  for (const ch of text) fireEvent.change(input, { target: { value: input.value + ch } });
};

describe('SettingsView — closing discards unsaved edits (ENG-3200)', () => {
  beforeEach(() => {
    spies.validateSettings.mockReset().mockImplementation(async () => ({ ok: true }));
    spies.fetchRecommendedModels.mockReset().mockImplementation(async () => ({}));
  });

  it('keeps rejected edits local until the view closes', async () => {
    const latest = { current: null };
    const onSave = vi.fn(async () => {
      throw new Error('Failed to save settings: changing organization settings requires an org admin.');
    });
    render(<Harness onSave={onSave} latest={latest} />);
    editBudget();
    clickSave();
    await screen.findByText(/requires an org admin/);
    expect(latest.current.maxContinuations).toBe('5');
    expect(screen.getByLabelText('Max auto-continues')).toHaveValue(9);

    reopen();

    expect(latest.current.maxContinuations).toBe(SERVER.maxContinuations);
  });

  it('discards an edit that was never saved', () => {
    const latest = { current: null };
    render(<Harness onSave={vi.fn()} latest={latest} />);
    editBudget();
    reopen();
    expect(latest.current.maxContinuations).toBe(SERVER.maxContinuations);
  });

  it('keeps an edit that saved successfully', async () => {
    const latest = { current: null };
    render(<Harness onSave={vi.fn(async () => ({}))} latest={latest} />);
    editBudget();
    clickSave();
    await waitFor(() => expect(screen.getByRole('button', { name: /^Saved$/ })).toBeInTheDocument());
    reopen();
    expect(latest.current.maxContinuations).toBe('9');
  });

  it('keeps a persisted edit when validation after the save fails', async () => {
    const latest = { current: null };
    spies.validateSettings.mockRejectedValue(new Error('validation unavailable'));
    const onSave = vi.fn(async () => ({}));
    render(<Harness onSave={onSave} latest={latest} />);
    editBudget();
    clickSave();
    await screen.findByText(/validation unavailable/);
    expect(onSave).toHaveBeenCalled();

    reopen();

    expect(latest.current.maxContinuations).toBe('9');
  });

  it('keeps model metadata the picker refreshed from the server', async () => {
    const latest = { current: null };
    spies.fetchRecommendedModels.mockResolvedValue({ modelEnabled: { sonnet: true, opus: true } });
    const initial = {
      modelMode: 'default',
      providers: [{ type: 'minds-cloud', apiKey: '***', mindsUrl: 'https://mdb.ai' }],
      providerStatus: { 'minds-cloud': 'ok' },
      providerTypeLabels: { 'minds-cloud': 'MindsHub' },
      planningModel: 'sonnet',
      codingModel: 'sonnet',
      recommendedModels: { 'minds-cloud': ['sonnet', 'opus'] },
      modelEnabled: { sonnet: true, opus: false },
    };
    render(<Harness onSave={vi.fn()} latest={latest} initial={initial} />);
    await userEvent.setup().click(screen.getByTitle(/Pick the model used for planning/));
    await waitFor(() => expect(latest.current.modelEnabled.opus).toBe(true));

    reopen();

    expect(latest.current.modelEnabled.opus).toBe(true);
  });
});



describe('SettingsView draft ownership', () => {
  beforeEach(() => {
    spies.validateSettings.mockReset().mockResolvedValue({ configReady: true });
  });

  it('keeps App unchanged while editing and submits only the edited field', async () => {
    const latest = { current: null };
    const onSave = vi.fn(async () => ({}));
    render(<Harness onSave={onSave} latest={latest} />);
    editBudget();
    expect(latest.current.maxContinuations).toBe('5');
    expect(screen.getByLabelText('Max auto-continues')).toHaveValue(9);
    clickSave();
    await waitFor(() => expect(latest.current.maxContinuations).toBe('9'));
    expect(onSave).toHaveBeenCalledWith({ maxContinuations: '9' });
  });

  it('discards a later draft back to the persisted value after verification fails', async () => {
    const latest = { current: null };
    spies.validateSettings.mockRejectedValue(new Error('validation unavailable'));
    render(<Harness onSave={vi.fn(async () => ({}))} latest={latest} />);
    editBudget();
    clickSave();
    await screen.findByText(/Settings saved, but verification failed/);
    fireEvent.change(screen.getByLabelText('Max auto-continues'), { target: { value: '10' } });
    reopen();
    expect(latest.current.maxContinuations).toBe('9');
    fireEvent.click(screen.getByRole('button', { name: 'Advanced Settings' }));
    expect(screen.getByLabelText('Max auto-continues')).toHaveValue(9);
  });

  it('preserves edits made during an in-flight save', async () => {
    const latest = { current: null };
    let resolveSave;
    const onSave = vi.fn(() => new Promise((resolve) => { resolveSave = resolve; }));
    render(<Harness onSave={onSave} latest={latest} />);
    editBudget();
    clickSave();
    fireEvent.change(screen.getByLabelText('Max auto-continues'), { target: { value: '10' } });
    resolveSave({});
    await screen.findByRole('button', { name: /^Save settings$/ });
    expect(latest.current.maxContinuations).toBe('9');
    expect(screen.getByLabelText('Max auto-continues')).toHaveValue(10);
    reopen();
    expect(latest.current.maxContinuations).toBe('9');
  });

  it('keeps an unrelated manual draft when appearance auto-saves', async () => {
    const latest = { current: null };
    const onSave = vi.fn(async () => ({}));
    render(<Harness onSave={onSave} latest={latest} initial={{ ...SERVER, showDots: false }} />);
    editBudget();
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    fireEvent.click(screen.getByLabelText('Animated background'));
    await waitFor(() => expect(latest.current.showDots).toBe(true));
    expect(latest.current.maxContinuations).toBe('5');
    fireEvent.click(screen.getByRole('button', { name: 'Agent' }));
    fireEvent.click(screen.getByRole('button', { name: 'Advanced Settings' }));
    expect(screen.getByLabelText('Max auto-continues')).toHaveValue(9);
    clickSave();
    await waitFor(() => expect(latest.current.maxContinuations).toBe('9'));
    expect(onSave.mock.calls[0][0]).toEqual({ showDots: true });
    expect(onSave.mock.calls[1][0]).toEqual({ maxContinuations: '9' });
  });
});


describe('SettingsView appearance request ownership', () => {
  it('auto-saves "Show where figures came from", on until turned off', async () => {
    const latest = { current: null };
    const onSave = vi.fn(async () => ({}));
    render(<Harness onSave={onSave} latest={latest} initial={{ ...SERVER, showFigureSources: true }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    const toggle = screen.getByLabelText('Show where figures came from');
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    await waitFor(() => expect(latest.current.showFigureSources).toBe(false));
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ showFigureSources: false });
    expect(toggle).not.toBeChecked();
    // Outside the wrapper that hides rows on a phone: the setting is about
    // reading answers, which a phone does too.
    expect(toggle.closest('.settings-hide-mobile')).toBeNull();
  });

  it('hides "Show where figures came from" on a server that does not serve the key', () => {
    render(<Harness onSave={vi.fn()} latest={{ current: null }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    // The Appearance pane rendered; only the figure switch is absent.
    expect(screen.getByLabelText('Animated background')).toBeInTheDocument();
    expect(screen.queryByLabelText('Show where figures came from')).toBeNull();
  });

  it.each([
    ['Sidebar title text', 'navTitle'],
    ['Greeting text', 'greeting'],
  ])('flushes the latest %s edit once when closed mid-debounce', async (label, key) => {
    // Fake setTimeout that follows the wall clock, so the debounce's wait is a clock move.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    const latest = { current: null };
    const onSave = vi.fn(async () => ({}));
    render(<Harness onSave={onSave} latest={latest} />);
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    fireEvent.change(screen.getByLabelText(label), { target: { value: 'First' } });
    fireEvent.change(screen.getByLabelText(label), { target: { value: 'Latest' } });
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'toggle' }));
    await waitFor(() => expect(latest.current[key]).toBe('Latest'));
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ [key]: 'Latest' });
    await act(async () => { await vi.advanceTimersByTimeAsync(650); });
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Sidebar title text', 'navTitle'],
    ['Greeting text', 'greeting'],
  ])('keeps %s typing made while an auto-save is in flight', async (label, key) => {
    const latest = { current: null };
    const refresh = { current: null };
    const pending = [];
    const onSave = vi.fn((patch) => new Promise((resolve) => {
      pending.push(() => resolve({ settings: patch }));
    }));
    render(<Harness onSave={onSave} latest={latest} refresh={refresh} />);
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    const input = screen.getByLabelText(label);

    typeChars(input, 'Hello');
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ [key]: 'Hello' }), { timeout: 2000 });
    typeChars(input, ' Wor');
    act(() => refresh.current({ [key]: 'Hel' }));
    expect(input).toHaveValue('Hello Wor');

    await act(async () => { pending.shift()(); });
    await waitFor(() => expect(latest.current[key]).toBe('Hello'));
    expect(input).toHaveValue('Hello Wor');

    typeChars(input, 'ld');
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith({ [key]: 'Hello World' }), { timeout: 2000 });
    while (pending.length) await act(async () => { pending.shift()(); });
    await waitFor(() => expect(latest.current[key]).toBe('Hello World'));
    expect(input).toHaveValue('Hello World');
  });

  it('does not commit a rejected appearance flush to App', async () => {
    const latest = { current: null };
    const onSave = vi.fn(async () => { throw new Error('rejected'); });
    render(<Harness onSave={onSave} latest={latest} initial={{ ...SERVER, navTitle: 'Before' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    fireEvent.change(screen.getByLabelText('Sidebar title text'), { target: { value: 'Rejected' } });
    fireEvent.click(screen.getByRole('button', { name: 'toggle' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledExactlyOnceWith({ navTitle: 'Rejected' }));
    expect(latest.current.navTitle).toBe('Before');
  });

  it('does not clear a reopened view preview when an old auto-save completes', async () => {
    const latest = { current: null };
    let resolveSave;
    const onSave = vi.fn(() => new Promise((resolve) => { resolveSave = resolve; }));
    const preview = {};
    const onAppearancePreview = (key, value) => {
      if (key === null) Object.keys(preview).forEach((k) => delete preview[k]);
      else if (value === undefined) delete preview[key];
      else preview[key] = value;
    };
    render(<Harness onSave={onSave} latest={latest} initial={{ ...SERVER, navTitle: 'Before' }}
      onAppearancePreview={onAppearancePreview} />);
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    fireEvent.change(screen.getByLabelText('Sidebar title text'), { target: { value: 'First' } });
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ navTitle: 'First' }));
    reopen();
    fireEvent.change(screen.getByLabelText('Sidebar title text'), { target: { value: 'Second' } });
    expect(preview.navTitle).toBe('Second');
    resolveSave({});
    await waitFor(() => expect(latest.current.navTitle).toBe('First'));
    expect(screen.getByLabelText('Sidebar title text')).toHaveValue('Second');
    expect(preview.navTitle).toBe('Second');
  });

  it('does not mark a newer appearance edit saved when an older request completes', async () => {
    const latest = { current: null };
    const pending = [];
    const onSave = vi.fn(() => new Promise((resolve) => { pending.push(resolve); }));
    render(<Harness onSave={onSave} latest={latest} initial={{ ...SERVER, showDots: false }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    fireEvent.click(screen.getByLabelText('Animated background'));
    fireEvent.click(screen.getByLabelText('Animated background'));
    pending[0]({});
    await waitFor(() => expect(latest.current.showDots).toBe(true));
    expect(screen.getByLabelText('Animated background')).not.toBeChecked();
    expect(screen.getByText('Saving…')).toBeInTheDocument();
    pending[1]({});
    await waitFor(() => expect(latest.current.showDots).toBe(false));
    expect(screen.getByText('Saved')).toBeInTheDocument();
  });
});

describe('SettingsView usage events', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    spies.validateSettings.mockReset().mockImplementation(async () => ({ ok: true }));
  });

  it('counts each opening with its section, and each section moved to', () => {
    render(<Harness onSave={vi.fn()} latest={{ current: null }} />);
    expect(trackSettingsOpened).toHaveBeenCalledExactlyOnceWith({ section: 'agent', from: null });
    expect(trackSettingsSectionViewed).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    expect(trackSettingsSectionViewed).toHaveBeenCalledExactlyOnceWith('appearance');

    reopen();
    expect(trackSettingsOpened).toHaveBeenCalledTimes(2);
    expect(trackSettingsOpened).toHaveBeenLastCalledWith({ section: 'appearance', from: null });
    expect(trackSettingsSectionViewed).toHaveBeenCalledTimes(1);
  });

  it('counts a saved setting by its name, never its value', async () => {
    render(<Harness onSave={vi.fn(async () => ({}))} latest={{ current: null }} />);
    editBudget();
    clickSave();
    await waitFor(() => expect(trackSettingsChanged).toHaveBeenCalledExactlyOnceWith('agent', ['maxContinuations']));
    expect(JSON.stringify(trackSettingsChanged.mock.calls)).not.toContain('9');
  });

  it('counts each setting under the section it was changed in when one save covers two sections', async () => {
    codeMode.on = true;
    try {
      const user = userEvent.setup();
      const onSave = vi.fn(async () => ({}));
      render(<Harness onSave={onSave} latest={{ current: null }} initial={{
        ...SERVER,
        memoryMode: 'autopilot',
        codingAgentModel: 'gpt-codex',
        recommendedModels: { 'minds-cloud': ['gpt-codex', 'opus'] },
        modelLabels: { 'gpt-codex': 'GPT 5.3 Codex', opus: 'Claude Opus 5' },
        modelEnabled: { 'gpt-codex': true, opus: true },
      }} />);
      // factory-m0 saves Memory mode the moment it's picked, so the Agent
      // section's edit in this save is the continuation budget.
      editBudget();
      await user.click(screen.getByRole('button', { name: 'Coding agent' }));
      const picker = await screen.findByRole('combobox', { name: 'Coding agent model' });
      await waitFor(() => expect(picker).toBeEnabled());
      await user.click(picker);
      await user.click(await screen.findByRole('option', { name: /Claude Opus 5/ }));
      clickSave();

      await waitFor(() => expect(trackSettingsChanged).toHaveBeenCalledTimes(2));
      expect(onSave).toHaveBeenCalledExactlyOnceWith({ maxContinuations: expect.anything(), codingAgentModel: 'opus' });
      expect(trackSettingsChanged).toHaveBeenCalledWith('agent', ['maxContinuations']);
      expect(trackSettingsChanged).toHaveBeenCalledWith('codingAgent', ['codingAgentModel']);
    } finally {
      codeMode.on = false;
    }
  });

  it('counts nothing when the save fails', async () => {
    const onSave = vi.fn(async () => { throw new Error('requires an org admin'); });
    render(<Harness onSave={onSave} latest={{ current: null }} />);
    editBudget();
    clickSave();
    await screen.findByText(/requires an org admin/);
    expect(trackSettingsChanged).not.toHaveBeenCalled();
  });

  it('counts a setting that saves on its own', async () => {
    const latest = { current: null };
    render(<Harness onSave={vi.fn(async () => ({}))} latest={latest} initial={{ ...SERVER, showFigureSources: true }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    fireEvent.click(screen.getByLabelText('Show where figures came from'));
    await waitFor(() => expect(trackSettingsChanged).toHaveBeenCalledExactlyOnceWith('appearance', ['showFigureSources']));
  });

  it('counts a setting that saves on its own once per opening, however often it saves', async () => {
    const onSave = vi.fn(async () => ({}));
    render(<Harness onSave={onSave} latest={{ current: null }} initial={{ ...SERVER, showFigureSources: true }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    const toggle = () => fireEvent.click(screen.getByLabelText('Show where figures came from'));
    for (let saves = 1; saves <= 3; saves += 1) {
      toggle();
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(saves));
    }
    expect(trackSettingsChanged).toHaveBeenCalledTimes(1);
    reopen();
    toggle();
    await waitFor(() => expect(trackSettingsChanged).toHaveBeenCalledTimes(2));
  });

  it('counts nothing when a setting that saves on its own is refused', async () => {
    const onSave = vi.fn(async () => { throw new Error('offline'); });
    render(<Harness onSave={onSave} latest={{ current: null }} initial={{ ...SERVER, showFigureSources: true }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    fireEvent.click(screen.getByLabelText('Show where figures came from'));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    await screen.findByText(/couldn.t save|failed/i);
    expect(trackSettingsChanged).not.toHaveBeenCalled();
  });

  it('leaves out a setting the save did not take', async () => {
    const onSave = vi.fn(async (patch) => ({ committedPatch: 'maxContinuations' in patch ? { maxContinuations: '9' } : {} }));
    render(<Harness onSave={onSave} latest={{ current: null }} initial={{ ...SERVER, showFigureSources: true }} />);
    editBudget();
    fireEvent.change(screen.getAllByRole('spinbutton')[0], { target: { value: '7' } });
    clickSave();
    await waitFor(() => expect(trackSettingsChanged).toHaveBeenCalledExactlyOnceWith('agent', ['maxContinuations']));

    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    fireEvent.click(screen.getByLabelText('Show where figures came from'));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    await screen.findByText('Saved');
    expect(trackSettingsChanged).toHaveBeenCalledTimes(1);
  });

  it('leaves out an edit put back to its saved value', async () => {
    render(<Harness onSave={vi.fn(async () => ({}))} latest={{ current: null }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Advanced Settings' }));
    const [first, second] = screen.getAllByRole('spinbutton');
    const saved = second.value;
    fireEvent.change(second, { target: { value: '9' } });
    fireEvent.change(second, { target: { value: saved } });
    fireEvent.change(first, { target: { value: '7' } });
    clickSave();
    await waitFor(() => expect(trackSettingsChanged).toHaveBeenCalledTimes(1));
    expect(trackSettingsChanged.mock.calls[0][1]).not.toContain('maxContinuations');
    expect(trackSettingsChanged.mock.calls[0][1]).toHaveLength(1);
  });
});
