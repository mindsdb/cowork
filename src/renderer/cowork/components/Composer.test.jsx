// Regression for ENG-992: the project menu's "+ New project" row (empty
// search) used to only focus the search input — visually nothing happened.
// It must open the "Start a new project" modal, and a create from that
// modal must select the new project on the composer.
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Composer from './Composer';
import { ToastProvider } from './ui/Toast';
import { MINDS_BILLING_URL, consoleUrlFor } from '../../lib/mindsUrls';
import { setDocsEnabled } from '../../lib/docsEnabled';
import { fetchSkills } from '../api';
import { reloadSkills } from '../lib/skillsStore';
import { HubUsageContext } from '../lib/hubUsageContext';
import { resetUsageBarDismissForTests } from '../lib/usageBarDismiss';

// Console links name the session's organization and account (ENG-4333).
const forOrg = (url) => consoleUrlFor(url, { organizationId: 'org-1', subject: 'u1' });
import { __resetDraftsForTests } from '../lib/draftStore';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    fetchSkills: vi.fn(async () => []),
    createProject: vi.fn(async (name) => ({ name })),
    writeProjectFile: vi.fn(async () => ({})),
    uploadProjectFiles: vi.fn(async () => ({})),
  };
});

/* Exercise the desktop-only chat picker with the same probe used by Factory. */
const hostSpies = vi.hoisted(() => ({
  openExternal: vi.fn(),
  cliVersions: vi.fn(async () => ({
    claude: { kind: 'version', version: '2.1.322' },
    codex: { kind: 'not_installed' },
  })),
}));
const accountMock = vi.hoisted(() => ({ user: { orgId: 'org-1', sub: 'u1' } }));
vi.mock('../hooks/useAccountUser', () => ({ useAccountUser: () => accountMock.user }));
vi.mock('../../platform/host', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    factoryLaunch: { ...actual.factoryLaunch, supportsHostedClaude: () => true },
    host: {
      ...actual.host,
      isWeb: false,
      factoryHealth: { cliVersions: hostSpies.cliVersions },
      openExternal: hostSpies.openExternal,
    },
  };
});

const analyticsSpies = vi.hoisted(() => ({ trackBillingOpened: vi.fn() }));
vi.mock('../lib/analytics', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, trackBillingOpened: analyticsSpies.trackBillingOpened };
});

/* `hubUsage` is the usage App provides; null, the context's own default,
   renders as if no provider were there. */
const renderComposer = (overrides = {}, { hubUsage = null } = {}) => {
  const props = {
    onSend: vi.fn(),
    project: { name: 'general' },
    projects: [{ name: 'general' }],
    onProjectChange: vi.fn(),
    onCreateProject: vi.fn(async ({ name }) => ({ name })),
    models: [],
    ...overrides,
  };
  /* The "+ New project" modal calls useToastManager(), which throws outside a
     provider. The real tree always has one (App wraps AppCore), so the
     composer renders inside one here too. */
  render(
    <HubUsageContext.Provider value={hubUsage}><Composer {...props} /></HubUsageContext.Provider>,
    { wrapper: ToastProvider },
  );
  return props;
};

async function openAgents(user) {
  await user.click(screen.getByRole('button', { name: 'Agents Anton' }));
  return screen.findByRole('menu', { name: /Who runs/ });
}

async function pickClaude(user) {
  const menu = await openAgents(user);
  await user.click(within(menu).getByRole('menuitemradio', { name: /^Claude\b/ }));
}

const openSlash = () => {
  const ta = screen.getByRole('textbox');
  fireEvent.change(ta, { target: { value: '/' } });
  ta.setSelectionRange(1, 1);
  fireEvent.select(ta);
  return ta;
};

const openNewProjectModal = async (user) => {
  // Query by the stable aria-label rather than DOM position/order — the
  // model picker moved into the composer toolbar (ENG-1656), ahead of the
  // project pill in document order, so "first .meta-pill" no longer means
  // "the project pill".
  await user.click(screen.getByRole('button', { name: 'Choose project' }));
  await user.click(screen.getByRole('button', { name: /new project/i }));
  return screen.findByText('Start a new project');
};

describe('Composer — "+ New project" (ENG-992)', () => {
  it('opens the Start a new project modal on click with an empty search', async () => {
    const user = userEvent.setup();
    renderComposer();
    expect(await openNewProjectModal(user)).toBeInTheDocument();
  });

  it('routes a modal create through onCreateProject and selects the new project', async () => {
    const user = userEvent.setup();
    const props = renderComposer();
    await openNewProjectModal(user);

    await user.type(screen.getByLabelText(/project name/i), 'acme');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(props.onCreateProject).toHaveBeenCalledWith({ name: 'acme', _alreadyCreated: true });
    expect(props.onProjectChange).toHaveBeenCalledWith({ name: 'acme' });
  });
});

describe('Composer — prefill selection (ENG-1137)', () => {
  it('appends a returned draft once per bump without sending it', async () => {
    const onSend = vi.fn();
    const props = { onSend, projects: [], models: [] };
    const { rerender } = render(<Composer {...props} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'draft' } });
    rerender(<Composer {...props} prefill={{ text: 'queued', bump: 1, append: true }} />);
    const field = screen.getByRole('textbox');
    await waitFor(() => expect(field.value).toBe('draft\nqueued'));
    rerender(<Composer {...props} prefill={{ text: 'queued', bump: 1, append: true }} />);
    expect(field.value).toBe('draft\nqueued');
    expect(onSend).not.toHaveBeenCalled();
  });

  it('sends a prefill once with the current handler even if the text already matches', async () => {
    const first = vi.fn();
    const current = vi.fn();
    const { rerender } = render(<Composer projects={[]} models={[]} onSend={first} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'send this' } });
    const prefill = { text: 'send this', bump: 1, send: true };
    rerender(<Composer projects={[]} models={[]} onSend={current} prefill={prefill} />);
    await waitFor(() => expect(current).toHaveBeenCalledTimes(1));
    rerender(<Composer projects={[]} models={[]} onSend={current} prefill={{ ...prefill }} />);
    expect(current.mock.calls[0][0]).toBe('send this');
    expect(current).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it('selects the given range after a prefill with `select`', async () => {
    const text = "Plan my week. I'm working on [things]. Keep it easy.";
    const start = text.indexOf('[');
    const end = text.indexOf(']') + 1;
    const { rerender } = render(<Composer onSend={vi.fn()} projects={[]} models={[]} />);
    rerender(<Composer onSend={vi.fn()} projects={[]} models={[]} prefill={{ text, bump: 1, select: [start, end] }} />);
    const ta = await screen.findByDisplayValue(text);
    expect(ta.value.slice(ta.selectionStart, ta.selectionEnd)).toBe('[things]');
  });

  it('updates the fence indicator after placing the caret inside a code block', async () => {
    const text = '```js\nlet x = 1;\n```';
    const { rerender } = render(<Composer onSend={vi.fn()} projects={[]} models={[]} />);
    rerender(<Composer onSend={vi.fn()} projects={[]} models={[]} prefill={{ text, bump: 1, select: [7, 7] }} />);
    const ta = screen.getByRole('textbox');
    await waitFor(() => expect(ta).toHaveValue(text));
    expect(ta.selectionStart).toBe(7);
    expect(ta.closest('.composer-wrap')).toHaveClass('in-fence');
  });

  it('parks the caret at the end when prefill has no `select`', async () => {
    const text = 'Build me a habit tracker as a live artifact.';
    const { rerender } = render(<Composer onSend={vi.fn()} projects={[]} models={[]} />);
    rerender(<Composer onSend={vi.fn()} projects={[]} models={[]} prefill={{ text, bump: 1 }} />);
    const ta = await screen.findByDisplayValue(text);
    expect(ta.selectionStart).toBe(text.length);
    expect(ta.selectionEnd).toBe(text.length);
  });
});

// ─── Model picker (ENG-1656) ─────────────────────────────────────────
//
// Section/tag/icon grouping logic itself is <ModelSelect>'s job now (see
// ModelSelect.test.jsx and lib/modelCatalog.test.js) — the composer just
// wires its own model state to it. These tests cover that wiring: the
// picker is reachable by its stable aria-label regardless of layout, a
// pick round-trips through onModelChange in the {id, name} shape callers
// expect, and modelReadOnly falls back to a fixed label (ChatView's
// "model is fixed once a task starts" behavior).

const MODEL_META = {
  modelProviders: { mindshub_air: 'anthropic', sonnet: 'anthropic', kimi: 'moonshot' },
  modelFamilies: { mindshub_air: 'mindshub_air', sonnet: 'sonnet', kimi: 'kimi' },
};
const MODELS = [
  { id: 'mindshub_air', name: 'MindsHub Air' },
  { id: 'sonnet', name: 'Claude Sonnet 5' },
  { id: 'kimi', name: 'Kimi K3' },
];

describe('Composer — model picker (ENG-1656)', () => {
  it('shows the current model on a combobox reachable by aria-label', () => {
    renderComposer({ models: MODELS, modelMeta: MODEL_META, model: MODELS[1] });
    expect(screen.getByRole('combobox', { name: 'Choose model' })).toHaveTextContent('Claude Sonnet 5');
  });

  it('selects a model and calls onModelChange with {id, name}', async () => {
    const user = userEvent.setup();
    const props = renderComposer({
      models: MODELS, modelMeta: MODEL_META, model: MODELS[0], onModelChange: vi.fn(),
    });

    await user.click(screen.getByRole('combobox', { name: 'Choose model' }));
    await user.click(screen.getByRole('option', { name: 'Kimi K3' }));

    expect(props.onModelChange).toHaveBeenCalledWith({ id: 'kimi', name: 'Kimi K3' });
  });

  it('re-checks wallet availability when the picker opens, once per window', async () => {
    // Parity with the Settings picker: without this, a user who hits "Add
    // credits" (external browser), tops up and returns finds the model
    // still greyed until they visit Settings or restart.
    const user = userEvent.setup();
    const onRefresh = vi.fn(async () => {});
    renderComposer({
      models: MODELS,
      modelMeta: { ...MODEL_META, onRefresh },
      model: MODELS[0],
    });

    const trigger = screen.getByRole('combobox', { name: 'Choose model' });
    await user.click(trigger); // open
    expect(onRefresh).toHaveBeenCalledTimes(1);
    await user.click(trigger); // close
    await user.click(trigger); // reopen inside the freshness window
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  // The bug this closes: a free user could pick a model the wallet can't pay
  // for, and the turn then ran a different, affordable model, because
  // resolution substitutes a pin it knows the gateway will deny. So the answer
  // came from one model while the picker named another.
  it('offers a needs-credits model as a disabled row that cannot be chosen', async () => {
    const user = userEvent.setup();
    const props = renderComposer({
      models: MODELS,
      modelMeta: { ...MODEL_META, modelEnabled: { mindshub_air: true, sonnet: false } },
      model: MODELS[0],
      onModelChange: vi.fn(),
    });

    await user.click(screen.getByRole('combobox', { name: 'Choose model' }));
    const locked = screen.getByRole('option', { name: /Claude Sonnet 5/ });
    expect(locked).toHaveAttribute('data-disabled');
    expect(locked).toHaveTextContent('Needs credits');
    // The row is closed off, so this button is the only thing left on it that
    // answers "how do I unlock this". Settings' top-up hint does not cover the
    // case: it renders for the CURRENT model, and the current model here is one
    // the wallet can pay for.
    expect(within(locked).getByRole('button', { name: 'Add credits' })).toBeInTheDocument();

    await user.click(locked);
    expect(props.onModelChange).not.toHaveBeenCalled();
  });

  // The mirror to settingsTransform's own assertion — the two option builders
  // are meant to produce the same row, and the only thing keeping them honest
  // is asserting the same facts on both.
  it('opens billing from a needs-credits row without selecting it', async () => {
    const user = userEvent.setup();
    const props = renderComposer({
      models: MODELS,
      modelMeta: { ...MODEL_META, modelEnabled: { mindshub_air: true, sonnet: false } },
      model: MODELS[0],
      onModelChange: vi.fn(),
    });

    await user.click(screen.getByRole('combobox', { name: 'Choose model' }));
    const locked = screen.getByRole('option', { name: /Claude Sonnet 5/ });
    await user.click(within(locked).getByRole('button', { name: 'Add credits' }));

    expect(hostSpies.openExternal).toHaveBeenCalledWith(forOrg(MINDS_BILLING_URL));
    expect(analyticsSpies.trackBillingOpened).toHaveBeenCalledWith('locked_model_row');
    // The row is disabled, so Base UI never reaches its select handler. This
    // pins that the button did not somehow route around that, not the
    // button's own stopPropagation, which no test here can distinguish.
    expect(props.onModelChange).not.toHaveBeenCalled();
  });

  it('leaves a model the wallet can pay for selectable', async () => {
    const user = userEvent.setup();
    const props = renderComposer({
      models: MODELS,
      modelMeta: { ...MODEL_META, modelEnabled: { mindshub_air: true, sonnet: false } },
      model: MODELS[0],
      onModelChange: vi.fn(),
    });

    await user.click(screen.getByRole('combobox', { name: 'Choose model' }));
    // Absent from the map, so available. Locking one row must not lock the list.
    await user.click(screen.getByRole('option', { name: 'Kimi K3' }));

    expect(props.onModelChange).toHaveBeenCalledWith({ id: 'kimi', name: 'Kimi K3' });
  });

  it('renders a fixed label instead of a picker when modelReadOnly', async () => {
    renderComposer({ models: MODELS, modelMeta: MODEL_META, model: MODELS[0], modelReadOnly: true });

    expect(screen.queryByRole('combobox', { name: 'Choose model' })).toBeNull();
    expect(screen.getByTitle('Model is fixed for this task')).toHaveTextContent('MindsHub Air');
  });
});

// ─── Reasoning effort pill (ENG-2591) ────────────────────────────────
//
// Effort is its own pill next to the model pill, the same <Select> Code
// mode's composer uses. These cases check the wiring: the pill reads the
// level the task will run at, hides for a model with no levels, and
// round-trips a pick through onEffortChange.

const MODEL_EFFORTS = { sonnet: { efforts: ['low', 'medium', 'high'], default: 'medium' } };
const effortPill = () => screen.getByRole('combobox', { name: 'Reasoning effort' });
const queryEffortPill = () => screen.queryByRole('combobox', { name: 'Reasoning effort' });

describe('Composer — reasoning effort pill (ENG-2591)', () => {
  it('shows the picked level on its own pill and leaves the model pill to the model', () => {
    renderComposer({
      models: MODELS,
      modelMeta: { ...MODEL_META, modelEfforts: MODEL_EFFORTS },
      model: MODELS[1], // sonnet
      effort: 'high',
    });
    expect(effortPill()).toHaveTextContent('High effort');
    expect(screen.getByRole('combobox', { name: 'Choose model' })).toHaveTextContent('Claude Sonnet 5');
    expect(screen.getByRole('combobox', { name: 'Choose model' })).not.toHaveTextContent('High');
  });

  it("shows the model's default level when nothing was picked", () => {
    renderComposer({
      models: MODELS,
      modelMeta: { ...MODEL_META, modelEfforts: MODEL_EFFORTS },
      model: MODELS[1],
      effort: '',
    });
    expect(effortPill()).toHaveTextContent('Medium effort');
  });

  // An empty pick sends no effort, and the server then runs the turn at the
  // effort saved beside the planning model in Settings, while the picked
  // model is that planning model. The pill has to say so, or a saved High
  // runs while the pill reads Medium.
  it('shows the effort saved in Settings when nothing was picked', () => {
    renderComposer({
      models: MODELS,
      modelMeta: { ...MODEL_META, modelEfforts: MODEL_EFFORTS, planningModel: 'sonnet', planningReasoningEffort: 'high' },
      model: MODELS[1],
      effort: '',
    });
    expect(effortPill()).toHaveTextContent('High effort');
  });

  it("shows the picked model's default when it isn't the planning model the effort was saved for", () => {
    renderComposer({
      models: MODELS,
      modelMeta: {
        ...MODEL_META,
        modelEfforts: { ...MODEL_EFFORTS, kimi: { efforts: ['low', 'high'], default: 'high' } },
        planningModel: 'kimi',
        planningReasoningEffort: 'low',
      },
      model: MODELS[1], // sonnet
      effort: '',
    });
    expect(effortPill()).toHaveTextContent('Medium effort');
  });

  it('lets an explicit pick win over the effort saved in Settings', () => {
    renderComposer({
      models: MODELS,
      modelMeta: { ...MODEL_META, modelEfforts: MODEL_EFFORTS, planningModel: 'sonnet', planningReasoningEffort: 'high' },
      model: MODELS[1],
      effort: 'low',
    });
    expect(effortPill()).toHaveTextContent('Low effort');
  });

  it("falls back to the model's default when the saved Settings effort is a level it does not offer", () => {
    renderComposer({
      models: MODELS,
      modelMeta: { ...MODEL_META, modelEfforts: MODEL_EFFORTS, planningModel: 'sonnet', planningReasoningEffort: 'max' },
      model: MODELS[1],
      effort: '',
    });
    expect(effortPill()).toHaveTextContent('Medium effort');
  });

  it('renders no effort pill for a model with no levels', () => {
    renderComposer({
      models: MODELS,
      modelMeta: { ...MODEL_META, modelEfforts: MODEL_EFFORTS },
      model: MODELS[0], // mindshub_air, not in MODEL_EFFORTS
      effort: '',
    });
    expect(queryEffortPill()).toBeNull();
  });

  it('fires onEffortChange with the picked level', async () => {
    const user = userEvent.setup();
    const props = renderComposer({
      models: MODELS,
      modelMeta: { ...MODEL_META, modelEfforts: MODEL_EFFORTS },
      model: MODELS[1],
      effort: 'medium',
      onEffortChange: vi.fn(),
    });

    await user.click(effortPill());
    await user.click(await screen.findByRole('option', { name: /^High/ }));

    expect(props.onEffortChange).toHaveBeenCalledWith('high');
  });

  it('drops a pick the model does not offer, so the pill and the request agree', () => {
    const props = renderComposer({
      models: MODELS,
      modelMeta: { ...MODEL_META, modelEfforts: MODEL_EFFORTS },
      model: MODELS[1], // sonnet: low / medium / high
      effort: 'max',
      onEffortChange: vi.fn(),
    });
    expect(props.onEffortChange).toHaveBeenCalledWith('');
    expect(effortPill()).toHaveTextContent('Medium effort');
  });

  it('keeps a pick until the catalog has loaded', () => {
    const props = renderComposer({
      models: MODELS,
      modelMeta: { ...MODEL_META, modelEfforts: {} },
      model: MODELS[1],
      effort: 'max',
      onEffortChange: vi.fn(),
    });
    expect(props.onEffortChange).not.toHaveBeenCalled();
    expect(queryEffortPill()).toBeNull();
  });

  it('keeps a pick when the catalog has no entry for the model', () => {
    // A partial map: the MindsHub bucket failed and only the direct-provider
    // entries came back. Missing is not the same as "no levels".
    const props = renderComposer({
      models: MODELS,
      modelMeta: { ...MODEL_META, modelEfforts: { 'claude-opus-4-8': { efforts: ['low', 'high'], default: 'high' } } },
      model: MODELS[1],
      effort: 'low',
      onEffortChange: vi.fn(),
    });
    expect(props.onEffortChange).not.toHaveBeenCalled();
  });

  it('keeps a pick the model offers', () => {
    const props = renderComposer({
      models: MODELS,
      modelMeta: { ...MODEL_META, modelEfforts: MODEL_EFFORTS },
      model: MODELS[1],
      effort: 'high',
      onEffortChange: vi.fn(),
    });
    expect(props.onEffortChange).not.toHaveBeenCalled();
  });

  it('renders no effort pill when no provider is connected', () => {
    renderComposer({
      models: [],
      modelMeta: { ...MODEL_META, modelEfforts: MODEL_EFFORTS },
      model: MODELS[1],
      effort: 'medium',
      onOpenSettings: vi.fn(),
    });
    expect(screen.queryByRole('combobox', { name: 'Choose model' })).toBeNull();
    expect(queryEffortPill()).toBeNull();
  });

  it('is fixed with the model under modelReadOnly', () => {
    renderComposer({
      models: MODELS,
      modelMeta: { ...MODEL_META, modelEfforts: MODEL_EFFORTS },
      model: MODELS[1],
      effort: 'medium',
      modelReadOnly: true,
    });
    expect(screen.queryByRole('combobox', { name: 'Choose model' })).toBeNull();
    expect(queryEffortPill()).toBeNull();
  });
});

// ─── "Model Router" default option (ENG-1656 follow-up) ──────────────
//
// The picker's first entry defers to whichever model this account's
// Settings has configured, instead of forcing a task to pin one specific
// model up front. It lives inside the MindsHub group (leading it) rather
// than pinned above every section. It's hidden for Claude Code
// specifically — the CLI's `--model` flag needs a real, concrete model id.

describe('Composer — "Model Router" default option (ENG-1656 follow-up)', () => {
  it('lists Model Router first overall, leading the MindsHub group', async () => {
    const user = userEvent.setup();
    renderComposer({ models: MODELS, modelMeta: MODEL_META, model: MODELS[0] });

    await user.click(screen.getByRole('combobox', { name: 'Choose model' }));
    const options = screen.getAllByRole('option');
    expect(options[0]).toHaveTextContent('Model Router');
  });

  it('groups Model Router under the MindsHub heading, ahead of MindsHub Air', async () => {
    const user = userEvent.setup();
    renderComposer({ models: MODELS, modelMeta: MODEL_META, model: MODELS[0] });

    await user.click(screen.getByRole('combobox', { name: 'Choose model' }));
    const listbox = screen.getByRole('listbox');
    const rows = within(listbox).getAllByText(/^(MindsHub|Model Router|MindsHub Air)$/);
    expect(rows.map((r) => r.textContent)).toEqual(['MindsHub', 'Model Router', 'MindsHub Air']);
  });

  it('selecting Model Router calls onModelChange with the sentinel id', async () => {
    const user = userEvent.setup();
    const props = renderComposer({
      models: MODELS, modelMeta: MODEL_META, model: MODELS[0], onModelChange: vi.fn(),
    });

    await user.click(screen.getByRole('combobox', { name: 'Choose model' }));
    await user.click(screen.getByRole('option', { name: 'Model Router' }));

    expect(props.onModelChange).toHaveBeenCalledWith({ id: 'model-router', name: 'Model Router' });
  });

  it('hides Model Router once Claude Code is the harness about to send', async () => {
    const user = userEvent.setup();
    renderComposer({
      models: MODELS, modelMeta: MODEL_META, model: MODELS[0], codingModeEnabled: true,
    });

    // Coding mode defaults to the Anton harness pill until switched —
    // Model Router is still offered until Claude Code is actually picked.
    await user.click(screen.getByRole('combobox', { name: 'Choose model' }));
    expect(screen.queryByRole('option', { name: 'Model Router' })).not.toBeNull();
    await user.keyboard('{Escape}');

    await pickClaude(user);

    await user.click(screen.getByRole('combobox', { name: 'Choose model' }));
    expect(screen.queryByRole('option', { name: 'Model Router' })).toBeNull();
  });

  it('the Model Router row has a settings shortcut that opens Settings without selecting it', async () => {
    const user = userEvent.setup();
    const props = renderComposer({
      models: MODELS, modelMeta: MODEL_META, model: MODELS[0],
      onModelChange: vi.fn(), onOpenSettings: vi.fn(),
    });

    await user.click(screen.getByRole('combobox', { name: 'Choose model' }));
    await user.click(screen.getByRole('button', { name: 'Router Settings' }));

    expect(props.onOpenSettings).toHaveBeenCalledWith('agent');
    expect(props.onModelChange).not.toHaveBeenCalled();
  });

  it('closes the dropdown itself before Settings opens, rather than leaving it stuck open behind the modal', async () => {
    const user = userEvent.setup();
    renderComposer({
      models: MODELS, modelMeta: MODEL_META, model: MODELS[0], onOpenSettings: vi.fn(),
    });

    await user.click(screen.getByRole('combobox', { name: 'Choose model' }));
    expect(screen.getByRole('option', { name: 'Model Router' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Router Settings' }));

    expect(screen.queryByRole('option', { name: 'Model Router' })).toBeNull();
  });

  it('hides the settings shortcut when onOpenSettings is not provided', async () => {
    const user = userEvent.setup();
    renderComposer({ models: MODELS, modelMeta: MODEL_META, model: MODELS[0] });

    await user.click(screen.getByRole('combobox', { name: 'Choose model' }));
    expect(screen.queryByRole('button', { name: 'Router Settings' })).toBeNull();
  });
});

// ─── Claude Code falls back to the account's Coding model ────────────
//
// Model Router can't drive Claude Code (no auto-routing concept in the
// CLI), so switching harness to Claude Code with nothing pickable — e.g.
// no MindsHub session, so `models` (the catalog) is empty — must not
// leave the task unlaunchable. It falls back to Settings' configured
// Coding model instead.

describe('Composer — Claude Code falls back to the Coding model default (ENG-1656 follow-up)', () => {
  it('auto-selects the Coding model default once Claude Code is picked with nothing selected', async () => {
    const user = userEvent.setup();
    const props = renderComposer({
      models: [], codingModeEnabled: true, onModelChange: vi.fn(),
      codingModelDefault: 'claude-sonnet-4-6',
    });

    await pickClaude(user);

    expect(props.onModelChange).toHaveBeenCalledWith({ id: 'claude-sonnet-4-6', name: 'claude-sonnet-4-6' });
  });

  it('uses the catalog label when the Coding model default is also a listed model', async () => {
    const user = userEvent.setup();
    const props = renderComposer({
      models: MODELS, modelMeta: MODEL_META, codingModeEnabled: true, onModelChange: vi.fn(),
      codingModelDefault: 'kimi',
    });

    await pickClaude(user);

    expect(props.onModelChange).toHaveBeenCalledWith({ id: 'kimi', name: 'Kimi K3' });
  });

  it('does not touch model selection when a real model is already picked', async () => {
    const user = userEvent.setup();
    const props = renderComposer({
      models: MODELS, modelMeta: MODEL_META, model: MODELS[1], codingModeEnabled: true,
      onModelChange: vi.fn(), codingModelDefault: 'claude-sonnet-4-6',
    });

    await pickClaude(user);

    expect(props.onModelChange).not.toHaveBeenCalled();
  });

  it('leaves nothing selected when no Coding model default is configured either', async () => {
    const user = userEvent.setup();
    const props = renderComposer({
      models: [], codingModeEnabled: true, onModelChange: vi.fn(),
    });

    await pickClaude(user);

    expect(props.onModelChange).not.toHaveBeenCalled();
  });

  it('sends the Coding model default even if the sync round-trip has not landed yet (same-tick safety net)', async () => {
    const user = userEvent.setup();
    const props = renderComposer({
      models: [], codingModeEnabled: true, sendsMeta: true,
      // onModelChange deliberately a no-op mock — this Composer instance's
      // `model` prop never actually updates, simulating a Send that races
      // ahead of the parent's state round-trip.
      onModelChange: vi.fn(),
      codingModelDefault: 'claude-sonnet-4-6',
      // Draft text persists (useDraft) keyed by conversationId — a fresh
      // key keeps this test isolated from any draft another test in this
      // file left behind under the shared default 'new' key.
      draftKey: 'claude-code-safety-net-test',
    });

    await pickClaude(user);
    await user.type(screen.getByRole('textbox'), 'fix the bug');
    await user.keyboard('{Enter}');

    expect(props.onSend).toHaveBeenCalledWith(
      'fix the bug',
      { harness: 'claude-code', model: 'claude-sonnet-4-6' },
    );
  });
});

// ─── No provider configured: a plain button, not a dropdown ──────────
//
// With no MindsHub/BYOK provider connected, `models` (the real catalog)
// is empty, so Model Router would be the only pickable row anyway — a
// dropdown that opens to one unpickable-in-practice option reads as
// broken. Composer shows a plain button styled like the closed picker
// pill (so it doesn't look like an unrelated control) with a settings
// gear instead of the dropdown caret, going straight to Settings.

describe('Composer — no provider configured (ENG-1656 follow-up)', () => {
  it('shows a plain Model Router button, not a combobox, when models is empty', () => {
    renderComposer({ models: [], modelMeta: MODEL_META, model: null, onOpenSettings: vi.fn() });

    expect(screen.queryByRole('combobox', { name: 'Choose model' })).toBeNull();
    const button = screen.getByRole('button', { name: 'Model Router' });
    expect(button).toHaveTextContent('Model Router');
  });

  it('clicking the button opens Settings directly, with no dropdown to open first', async () => {
    const user = userEvent.setup();
    const props = renderComposer({
      models: [], modelMeta: MODEL_META, model: null, onOpenSettings: vi.fn(),
    });

    await user.click(screen.getByRole('button', { name: 'Model Router' }));

    expect(props.onOpenSettings).toHaveBeenCalledWith('agent');
  });

  it('falls back to the normal dropdown when onOpenSettings is not provided', () => {
    renderComposer({ models: [], modelMeta: MODEL_META, model: null });

    expect(screen.getByRole('combobox', { name: 'Choose model' })).toBeInTheDocument();
  });

  it('keeps the normal dropdown once real models are available', () => {
    renderComposer({
      models: MODELS, modelMeta: MODEL_META, model: MODELS[0], onOpenSettings: vi.fn(),
    });

    expect(screen.getByRole('combobox', { name: 'Choose model' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Model Router' })).toBeNull();
  });
});

/* With MindsHub configured, an empty catalog is a list App is still fetching
   (useModelListRetry), not a missing provider: the pill says it is loading,
   or that the models couldn't load once App's retries have run out, and a
   click retries the MindsHub listing instead of sending the person to
   Settings. */
describe('Composer: MindsHub models still loading', () => {
  const pendingProps = (meta) => ({
    onSend: vi.fn(),
    project: { name: 'general' },
    projects: [{ name: 'general' }],
    onProjectChange: vi.fn(),
    models: [],
    model: null,
    onOpenSettings: vi.fn(),
    modelMeta: { ...MODEL_META, onRefresh: vi.fn(), onRetryModels: vi.fn(), ...meta },
  });

  it('shows a busy loading pill whose click retries only the MindsHub listing, not the Settings shortcut', async () => {
    const user = userEvent.setup();
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    const onRetryModels = vi.fn().mockResolvedValue(undefined);
    const props = renderComposer({
      models: [], modelMeta: { ...MODEL_META, modelsLoading: true, onRefresh, onRetryModels }, model: null, onOpenSettings: vi.fn(),
    });

    expect(screen.queryByRole('combobox', { name: 'Choose model' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Model Router' })).toBeNull();
    const pill = screen.getByRole('button', { name: 'Loading models' });
    expect(pill).toHaveAttribute('aria-busy', 'true');
    await user.hover(pill);
    expect(await screen.findByText('Loading models… Click to try again.')).toBeInTheDocument();

    await user.click(pill);
    expect(onRetryModels).toHaveBeenCalledTimes(1);
    // onRefresh forces every listing, a custom endpoint's included.
    expect(onRefresh).not.toHaveBeenCalled();
    expect(props.onOpenSettings).not.toHaveBeenCalled();
  });

  it('settles to "Couldn\'t load models" with no spinner, and a click still retries', async () => {
    const user = userEvent.setup();
    const onRetryModels = vi.fn().mockResolvedValue(undefined);
    const props = renderComposer({
      models: [], modelMeta: { ...MODEL_META, modelsUnavailable: true, onRefresh: vi.fn(), onRetryModels }, model: null, onOpenSettings: vi.fn(),
    });

    expect(screen.queryByRole('button', { name: 'Loading models' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Model Router' })).toBeNull();
    const pill = screen.getByRole('button', { name: "Couldn't load models" });
    // The loading pill's text is the label plus a spinner frame; a settled pill shows the label alone.
    expect(pill).toHaveTextContent(/^Couldn't load models$/);
    expect(pill).not.toHaveAttribute('aria-busy');
    await user.hover(pill);
    expect(await screen.findByText('Click to try again, or check your provider in Settings.')).toBeInTheDocument();

    await user.click(pill);
    expect(onRetryModels).toHaveBeenCalledTimes(1);
    expect(props.onOpenSettings).not.toHaveBeenCalled();
  });

  it('keeps focus on the pill as it settles', () => {
    const props = pendingProps({ modelsLoading: true });
    const { rerender } = render(<Composer {...props} />, { wrapper: ToastProvider });
    const pill = screen.getByRole('button', { name: 'Loading models' });
    act(() => pill.focus());

    rerender(<Composer {...props} modelMeta={{ ...props.modelMeta, modelsLoading: false, modelsUnavailable: true }} />);
    expect(screen.getByRole('button', { name: "Couldn't load models" })).toHaveFocus();
  });

  it('keeps the "Connect a provider" button when no provider is configured', async () => {
    const user = userEvent.setup();
    const onRefresh = vi.fn();
    const onRetryModels = vi.fn();
    const props = renderComposer({
      models: [], modelMeta: { ...MODEL_META, modelsLoading: false, onRefresh, onRetryModels }, model: null, onOpenSettings: vi.fn(),
    });

    expect(screen.queryByRole('button', { name: 'Loading models' })).toBeNull();
    const button = screen.getByRole('button', { name: 'Model Router' });
    await user.hover(button);
    expect(await screen.findByText('Connect a provider in Settings to choose a model')).toBeInTheDocument();

    await user.click(button);
    expect(props.onOpenSettings).toHaveBeenCalledWith('agent');
    expect(onRefresh).not.toHaveBeenCalled();
    expect(onRetryModels).not.toHaveBeenCalled();
  });

  it('shows the picker as soon as the models arrive', () => {
    renderComposer({
      models: MODELS, modelMeta: { ...MODEL_META, modelsLoading: true, onRefresh: vi.fn() }, model: MODELS[0], onOpenSettings: vi.fn(),
    });

    expect(screen.getByRole('combobox', { name: 'Choose model' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Loading models' })).toBeNull();
  });

  it('announces the arrival in a live region that was there, empty, while loading', () => {
    const props = pendingProps({ modelsLoading: true });
    const { rerender } = render(<Composer {...props} />, { wrapper: ToastProvider });
    // aria-live reads changes only, so the region must be mounted and empty before the text lands.
    const textWhileLoading = new Map(screen.getAllByRole('status').map((el) => [el, el.textContent]));

    rerender(<Composer {...props} models={MODELS} model={MODELS[0]} modelMeta={{ ...props.modelMeta, modelsLoading: false }} />);
    const announced = screen.getByText('Models loaded');
    expect(announced).toHaveAttribute('role', 'status');
    expect(announced).toHaveClass('sr-only');
    expect(textWhileLoading.get(announced)).toBe('');
  });

  it('announces nothing when the models were there from the start', () => {
    const props = pendingProps({});
    render(<Composer {...props} models={MODELS} model={MODELS[0]} />, { wrapper: ToastProvider });
    expect(screen.queryByText('Models loaded')).toBeNull();
  });

  it('moves focus from the pill to the model picker that replaces it', () => {
    const props = pendingProps({ modelsUnavailable: true });
    const { rerender } = render(<Composer {...props} />, { wrapper: ToastProvider });
    act(() => screen.getByRole('button', { name: "Couldn't load models" }).focus());

    rerender(<Composer {...props} models={MODELS} model={MODELS[0]} modelMeta={{ ...props.modelMeta, modelsUnavailable: false }} />);
    expect(screen.getByRole('combobox', { name: 'Choose model' })).toHaveFocus();
  });

  it('leaves focus alone when the pill did not have it', () => {
    const props = pendingProps({ modelsLoading: true });
    const { rerender } = render(<Composer {...props} />, { wrapper: ToastProvider });
    const textbox = screen.getByRole('textbox');
    act(() => textbox.focus());

    rerender(<Composer {...props} models={MODELS} model={MODELS[0]} modelMeta={{ ...props.modelMeta, modelsLoading: false }} />);
    expect(screen.getByRole('combobox', { name: 'Choose model' })).not.toHaveFocus();
    expect(textbox).toHaveFocus();
  });
});

// ─── Harness picker reflects Settings → Coding Mode (ENG-1656 follow-up) ──
//
// The pill's options come from the harnessClaudeCodeEnabled prop (default
// true), not a fixed list. Anton has no enable prop and is always offered,
// so with Claude off there is one option and the picker is hidden
// rather than shown as a control that cannot change anything.

describe('Composer — harness picker honors the per-harness enable flags', () => {
  it('names the two chat paths and their payers in the shared Agents menu', async () => {
    renderComposer({ codingModeEnabled: true });

    const menu = await openAgents(userEvent.setup());
    const rows = within(menu).getAllByRole('menuitemradio');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText('Claude', { exact: true })).toBeVisible();
    expect(rows[0]).toHaveTextContent('your Claude plan');
    expect(within(rows[1]).getByText('Anton', { exact: true })).toBeVisible();
    expect(rows[1]).toHaveTextContent('your MindsHub credits, or your provider key');
    await userEvent.click(rows[0]);
    expect(screen.getByRole('button', { name: 'Agents Claude' })).toBeVisible();
  });

  it('keeps a missing Claude selectable in chat and identifies it in the tooltip', async () => {
    hostSpies.cliVersions.mockResolvedValueOnce({
      claude: { kind: 'not_installed' }, codex: { kind: 'not_installed' },
    });
    renderComposer({ codingModeEnabled: true });

    const menu = await openAgents(userEvent.setup());
    const claude = within(menu).getByRole('menuitemradio', { name: /^Claude\b/ });
    await waitFor(() => expect(claude).toHaveAttribute('title', "Claude Code isn't installed on this computer"));
    expect(claude).toBeEnabled();
  });

  it.each([
    ['ordinary chat', { codingModeEnabled: false }],
    ['settings allow only Anton', { codingModeEnabled: true, harnessClaudeCodeEnabled: false }],
  ])('hides the harness menu in %s', async (_label, props) => {
    renderComposer(props);
    await screen.findByRole('textbox');
    expect(screen.queryByRole('button', { name: /^Agents\b/ })).toBeNull();
  });

  it('never sends a harness that got disabled after it was picked (e.g. Settings changed elsewhere)', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    const baseProps = {
      onSend, project: { name: 'general' }, projects: [{ name: 'general' }],
      onProjectChange: vi.fn(), onCreateProject: vi.fn(async ({ name }) => ({ name })),
      models: MODELS, modelMeta: MODEL_META, model: MODELS[0], codingModeEnabled: true,
      sendsMeta: true, draftKey: 'harness-fallback-test',
    };
    const { rerender } = render(<Composer {...baseProps} />);

    await pickClaude(user);
    // Claude gets disabled from underneath the already-open composer.
    rerender(<Composer {...baseProps} harnessClaudeCodeEnabled={false} />);

    expect(screen.queryByRole('button', { name: /^Agents\b/ })).toBeNull();

    // The send falls back to what is still offered, never the disabled pick.
    await user.type(screen.getByRole('textbox'), 'hello');
    await user.keyboard('{Enter}');
    expect(onSend).toHaveBeenCalledWith('hello', expect.objectContaining({ harness: 'anton' }));
  });
});

describe('Composer — task-mode chip (ENG-1594)', () => {
  const MODE = {
    id: 'slides', pillLabel: 'Create slides', chipLabel: 'Slides',
    icon: 'presentation', placeholder: 'Describe your presentation topic',
    instruction: 'Create a slide presentation.', samplesVariant: 'cards', samples: [],
  };

  it('renders no chip without a taskMode', () => {
    renderComposer();
    expect(screen.queryByRole('button', { name: /remove .* mode/i })).not.toBeInTheDocument();
  });

  it('renders the chip and clears the mode on click', async () => {
    const user = userEvent.setup();
    const onClearTaskMode = vi.fn();
    renderComposer({ taskMode: MODE, onClearTaskMode, placeholder: MODE.placeholder });
    const chip = screen.getByRole('button', { name: 'Remove Slides mode' });
    expect(chip).toHaveTextContent('Slides');
    expect(screen.getByPlaceholderText(MODE.placeholder)).toBeInTheDocument();
    await user.click(chip);
    expect(onClearTaskMode).toHaveBeenCalledTimes(1);
  });
});

// ENG-1100: every clipboard paste arrives as "image.png", so two screenshots in
// one conversation were indistinguishable. The composer renames them on the way
// in — and does it synchronously, or a user who hits Enter right after Ctrl+V
// would send the message before the attachment chip exists.
describe('Composer — pasted image names (ENG-1100)', () => {
  const CLIPBOARD_NAME = /^clipboard_\d+_[0-9a-f]{8}\.png$/;

  const textarea = () => document.querySelector('textarea.composer-textarea');

  const pasteFiles = (files) => fireEvent.paste(textarea(), {
    clipboardData: {
      items: files.map((f) => ({ kind: 'file', getAsFile: () => f })),
      files,
    },
  });

  const pastedImage = (bytes) =>
    new File([new Uint8Array(bytes)], 'image.png', { type: 'image/png' });

  it('gives two pasted screenshots distinct clipboard_* names', () => {
    const onAttachFiles = vi.fn();
    renderComposer({ onAttachFiles });

    // Different byte lengths: extractClipboardFiles dedupes on name+size, and
    // both files are still called "image.png" at that point.
    pasteFiles([pastedImage([1, 2, 3]), pastedImage([1, 2, 3, 4])]);

    expect(onAttachFiles).toHaveBeenCalledTimes(1);
    const attached = onAttachFiles.mock.calls[0][0];
    expect(attached).toHaveLength(2);
    expect(attached[0].name).toMatch(CLIPBOARD_NAME);
    expect(attached[1].name).toMatch(CLIPBOARD_NAME);
    expect(attached[0].name).not.toBe(attached[1].name);
  });

  it('returns focus to the text box after a file is picked', async () => {
    const onAttachFiles = vi.fn();
    const { container } = render(<Composer onSend={vi.fn()} project={{ name: 'general' }} projects={[{ name: 'general' }]} models={[]} onAttachFiles={onAttachFiles} />);
    const input = container.querySelector('input[type=file]');
    input.focus();
    fireEvent.change(input, { target: { files: [pastedImage([1])] } });
    await waitFor(() => expect(textarea()).toHaveFocus());
    expect(onAttachFiles).toHaveBeenCalledTimes(1);
  });

  it('attaches synchronously and swallows the paste', () => {
    const onAttachFiles = vi.fn();
    renderComposer({ onAttachFiles });

    // No await anywhere: onAttachFiles must have run inside the paste handler.
    const notPrevented = pasteFiles([pastedImage([1, 2, 3])]);

    expect(onAttachFiles).toHaveBeenCalledTimes(1);
    expect(notPrevented).toBe(false);
  });

  it('leaves a text paste alone', () => {
    const onAttachFiles = vi.fn();
    renderComposer({ onAttachFiles });

    const notPrevented = pasteFiles([]);

    expect(onAttachFiles).not.toHaveBeenCalled();
    expect(notPrevented).toBe(true);
  });

  it('keeps a real filename when a named image is pasted', () => {
    const onAttachFiles = vi.fn();
    renderComposer({ onAttachFiles });

    pasteFiles([new File([new Uint8Array([1])], 'chart.png', { type: 'image/png' })]);

    expect(onAttachFiles.mock.calls[0][0][0].name).toBe('chart.png');
  });
});

// The legacy `.menu` keyframe rises from below, which only suits a menu that
// opens upward. A menu placed below the composer has to slide down instead.
describe('Composer — slash menu entrance direction', () => {
  afterEach(() => vi.restoreAllMocks());

  const openSlashWithComposerAt = (top) => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      top, bottom: top + 80, left: 0, right: 600, width: 600, height: 80, x: 0, y: top,
    });
    renderComposer();
    openSlash();
    return screen.getByRole('listbox', { name: 'Skills and actions' });
  };

  it('slides down when it opens below a composer near the top of the window', () => {
    expect(openSlashWithComposerAt(100)).toHaveClass('menu--drop-down');
  });

  it('keeps the upward entrance when it opens above the composer', () => {
    expect(openSlashWithComposerAt(600)).not.toHaveClass('menu--drop-down');
  });
});

it('offers and highlights chat skills while leaving Factory guidance out of the composer', async () => {
  fetchSkills.mockResolvedValueOnce({ skills: [
    { label: 'docs' },
    { label: 'cowork-factory:docs', isBuiltin: true, factoryOnly: true },
    { label: 'renamed-agent', factoryOnly: true },
    { label: 'operator-guide', isBuiltin: true },
  ] });
  await act(() => reloadSkills());
  renderComposer();
  const input = openSlash();
  const picker = within(screen.getByRole('listbox', { name: 'Skills and actions' }));
  expect(picker.getByRole('option', { name: 'docs' })).toBeInTheDocument();
  expect(picker.getByRole('option', { name: 'operator-guide' })).toBeInTheDocument();
  expect(picker.queryByRole('option', { name: 'cowork-factory:docs' })).toBeNull();
  expect(picker.queryByRole('option', { name: 'renamed-agent' })).toBeNull();

  fireEvent.click(picker.getByRole('option', { name: 'docs' }));
  expect(input).toHaveValue('/docs ');
  fireEvent.change(input, { target: { value: '/renamed-agent /docs' } });
  expect([...document.querySelectorAll('.overlay-slash-mention')].map((node) => node.textContent)).toEqual(['/docs']);
});

describe('Composer — slash menu closing on blur', () => {
  afterEach(() => vi.useRealTimers());

  it('closes the menu 120 ms after the prompt box loses focus', () => {
    vi.useFakeTimers();
    renderComposer();
    const ta = openSlash();
    expect(screen.getByRole('listbox', { name: 'Skills and actions' })).toBeInTheDocument();

    fireEvent.blur(ta);
    act(() => { vi.advanceTimersByTime(119); });
    expect(screen.getByRole('listbox', { name: 'Skills and actions' })).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.queryByRole('listbox', { name: 'Skills and actions' })).toBeNull();
  });

  it('keeps the menu open when the prompt box regains focus before it closes', () => {
    vi.useFakeTimers();
    renderComposer();
    const ta = openSlash();

    fireEvent.blur(ta);
    act(() => { vi.advanceTimersByTime(60); });
    fireEvent.focus(ta);
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.getByRole('listbox', { name: 'Skills and actions' })).toBeInTheDocument();
  });

  it('starts no timer that fires after the Composer unmounts', () => {
    vi.useFakeTimers();
    renderComposer();
    fireEvent.blur(openSlash());
    cleanup();

    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('Composer — "Write it as a doc"', () => {
  const pick = async (user) => {
    await user.click(screen.getByRole('button', { name: 'Add context' }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Write it as a doc' }));
  };
  const sendText = async (user, text) => {
    await user.type(screen.getByRole('textbox'), text);
    await user.keyboard('{Enter}');
  };

  it('goes with the one message it was chosen for in a chat', async () => {
    const user = userEvent.setup();
    const props = renderComposer({ draftKey: 'doc-output-chat' });
    await pick(user);
    expect(screen.getByRole('button', { name: 'Output: Doc. Remove' })).toBeInTheDocument();
    await sendText(user, 'Write up the plan');
    // Third, after the attachments position ChatView's onSend keeps for queued files.
    expect(props.onSend).toHaveBeenLastCalledWith('Write up the plan', null, { output: 'doc' });
    expect(screen.queryByRole('button', { name: 'Output: Doc. Remove' })).toBeNull();
    await sendText(user, 'Thanks');
    expect(props.onSend).toHaveBeenLastCalledWith('Thanks');
  });

  it('rides in the send meta from home', async () => {
    const user = userEvent.setup();
    const props = renderComposer({ sendsMeta: true, draftKey: 'doc-output-home' });
    await pick(user);
    await sendText(user, 'Draft the memo');
    expect(props.onSend).toHaveBeenLastCalledWith('Draft the memo', expect.objectContaining({ output: 'doc' }));
  });

  it('can be taken back before the send', async () => {
    const user = userEvent.setup();
    const props = renderComposer({ draftKey: 'doc-output-undo' });
    await pick(user);
    await user.click(screen.getByRole('button', { name: 'Output: Doc. Remove' }));
    await sendText(user, 'Just answer');
    expect(props.onSend).toHaveBeenLastCalledWith('Just answer');
  });

  it('stays with the chat it was chosen in', async () => {
    // Found in review: ChatView keeps one Composer across chats, so a doc
    // chosen in one chat went out with the next chat's message.
    const user = userEvent.setup();
    const props = { onSend: vi.fn(), project: { name: 'general' }, projects: [{ name: 'general' }], onProjectChange: vi.fn(), models: [] };
    const { rerender } = render(<Composer {...props} conversationId="doc-pick-a" />);
    await pick(user);
    rerender(<Composer {...props} conversationId="doc-pick-b" />);
    expect(screen.queryByRole('button', { name: 'Output: Doc. Remove' })).toBeNull();
    await sendText(user, 'Just answer');
    expect(props.onSend).toHaveBeenLastCalledWith('Just answer');
    // Nor does it come back with the chat it was chosen in.
    rerender(<Composer {...props} conversationId="doc-pick-a" />);
    expect(screen.queryByRole('button', { name: 'Output: Doc. Remove' })).toBeNull();
  });
});

describe('Composer — "Write it as a doc" on a deployment without doc tools', () => {
  afterEach(() => { act(() => setDocsEnabled(true)); });

  it('is not offered', async () => {
    setDocsEnabled(false);
    const user = userEvent.setup();
    renderComposer({ draftKey: 'doc-output-off' });
    await user.click(screen.getByRole('button', { name: 'Add context' }));
    expect(await screen.findByRole('button', { name: /Attach files/ })).toBeInTheDocument();
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Write it as a doc' })).toBeNull();
  });

  it('drops a pick made before docs went off', async () => {
    const user = userEvent.setup();
    const props = renderComposer({ draftKey: 'doc-output-went-off' });
    await user.click(screen.getByRole('button', { name: 'Add context' }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Write it as a doc' }));
    expect(screen.getByRole('button', { name: 'Output: Doc. Remove' })).toBeInTheDocument();
    act(() => setDocsEnabled(false));
    expect(screen.queryByRole('button', { name: 'Output: Doc. Remove' })).toBeNull();
    await user.type(screen.getByRole('textbox'), 'Write up the plan');
    await user.keyboard('{Enter}');
    expect(props.onSend).toHaveBeenLastCalledWith('Write up the plan');
  });
});

describe('Composer — a caller\'s send rule', () => {
  beforeEach(() => { __resetDraftsForTests(); });

  it('sends only what the rule allows, by button and by Enter', async () => {
    const user = userEvent.setup();
    const canSend = vi.fn((value) => value.includes('ok'));
    const { onSend } = renderComposer({ canSend });
    const ta = screen.getByRole('textbox');

    await user.type(ta, 'nope');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(onSend).not.toHaveBeenCalled();

    await user.type(ta, ' ok');
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
    await user.keyboard('{Enter}');
    expect(onSend.mock.calls).toEqual([['nope ok']]);
  });

  it('can send with nothing typed when the rule says so', async () => {
    const user = userEvent.setup();
    const { onSend } = renderComposer({ canSend: () => true });

    await user.click(screen.getByRole('button', { name: 'Send' }));

    expect(onSend).toHaveBeenCalledWith('');
  });

  it('keeps the usual rule without one: text is needed', () => {
    renderComposer();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });
});

describe('Composer: the usage bar', () => {
  /* A chat on MindsHub with 5% of the free allowance left and no balance,
     which the bar warns about. */
  const hubUsage = {
    providerType: 'minds-cloud',
    usage: {
      reachable: true,
      freeTokens: { limit: 100, remaining: 5, resetsAt: '2099-09-11T12:00:00Z' },
      balance: null,
      autoTopUp: null,
    },
  };
  beforeEach(() => { resetUsageBarDismissForTests(); });

  it('warns above the box by default', () => {
    renderComposer({}, { hubUsage });
    expect(screen.getByText('5% of your free allowance left.')).toBeInTheDocument();
  });

  it('draws no bar, and announces nothing, with hideUsage', () => {
    renderComposer({ hideUsage: true }, { hubUsage });
    expect(screen.getByRole('textbox')).toBeInTheDocument();
    /* Neither the bar's title nor its announcement region. */
    expect(screen.queryAllByText(/of your free allowance left/)).toEqual([]);
  });
});

// ─── Enter on a touch keyboard (ENG-5266) ────────────────────────────
//
// On a phone the keyboard's return key is the only way to a new line, and
// the send button sends; with a mouse, Enter still sends.
describe('Enter on a touch keyboard', () => {
  const coarsePointer = (coarse) => vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    matches: coarse && query === '(pointer: coarse)',
    media: query,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  }));
  afterEach(() => vi.restoreAllMocks());

  it('makes a new line, and the send button sends both lines', async () => {
    coarsePointer(true);
    const user = userEvent.setup();
    const props = renderComposer({ draftKey: 'touch-enter-newline' });
    const box = screen.getByRole('textbox');

    await user.type(box, 'first line{Enter}second line');
    expect(props.onSend).not.toHaveBeenCalled();
    expect(box).toHaveValue('first line\nsecond line');
    expect(box).toHaveAttribute('enterkeyhint', 'enter');

    await user.click(screen.getByRole('button', { name: /^send/i }));
    expect(props.onSend).toHaveBeenCalledWith('first line\nsecond line');
  });

  it('still sends with Cmd/Ctrl+Enter, for a tablet with a hardware keyboard', async () => {
    coarsePointer(true);
    const user = userEvent.setup();
    const props = renderComposer({ draftKey: 'touch-enter-ctrl' });

    await user.type(screen.getByRole('textbox'), 'ship it');
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(props.onSend).toHaveBeenCalledWith('ship it');
  });

  it('sends on a plain Enter with a mouse or trackpad, as before', async () => {
    coarsePointer(false);
    const user = userEvent.setup();
    const props = renderComposer({ draftKey: 'mouse-enter-sends' });
    const box = screen.getByRole('textbox');

    await user.type(box, 'hello{Enter}');
    expect(props.onSend).toHaveBeenCalledWith('hello');
    expect(box).toHaveAttribute('enterkeyhint', 'send');
  });
});

// ─── One send per keyboard press while a send is in flight (ENG-5258) ──
//
// The send button is disabled while a send is settling, but Enter and
// Cmd/Ctrl+Enter reach handleSend directly. onSend waits on a health check
// before it queues a message typed while a turn runs, and the send button
// is the stop square then, so a person pressing send again in that window
// got the same message queued once per press. Every press after the first
// must do nothing until the send settles, and the box clears once it has.
describe('a keyboard send while the previous send is still settling', () => {
  const coarsePointer = (coarse) => vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    matches: coarse && query === '(pointer: coarse)',
    media: query,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  }));
  beforeEach(() => { __resetDraftsForTests(); });
  afterEach(() => vi.restoreAllMocks());

  // A send that settles only when the test says so, as a queue into a
  // running turn does once its preflight checks come back.
  const pendingSend = () => {
    let settle;
    const onSend = vi.fn(() => new Promise((resolve) => { settle = resolve; }));
    return { onSend, settle: () => act(async () => { settle(true); }) };
  };

  it('queues once for several Enter presses with a mouse, then clears the box', async () => {
    coarsePointer(false);
    const user = userEvent.setup();
    const { onSend, settle } = pendingSend();
    renderComposer({ onSend, streaming: true, onStop: vi.fn(), draftKey: 'mouse-enter-once' });
    const box = screen.getByRole('textbox');

    await user.type(box, 'use the sales DB instead{Enter}{Enter}{Enter}');
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith('use the sales DB instead');
    // The text stays until the send settles: a failed send keeps it.
    expect(box).toHaveValue('use the sales DB instead');

    await settle();
    expect(box).toHaveValue('');

    // With nothing in the box, Enter does nothing.
    await user.keyboard('{Enter}');
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('queues once for several Cmd/Ctrl+Enter presses on a touch keyboard, then clears the box', async () => {
    coarsePointer(true);
    const user = userEvent.setup();
    const { onSend, settle } = pendingSend();
    renderComposer({ onSend, streaming: true, onStop: vi.fn(), draftKey: 'touch-enter-once' });
    const box = screen.getByRole('textbox');

    await user.type(box, 'and the Q3 figures');
    await user.keyboard('{Control>}{Enter}{Enter}{Enter}{/Control}');
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith('and the Q3 figures');
    expect(box).toHaveValue('and the Q3 figures');

    await settle();
    expect(box).toHaveValue('');

    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('keeps Stop available and sends once from the touch button during a turn', async () => {
    coarsePointer(true);
    const user = userEvent.setup();
    const { onSend, settle } = pendingSend();
    const onStop = vi.fn();
    renderComposer({ onSend, streaming: true, onStop, draftKey: 'touch-send' });
    const box = screen.getByRole('textbox');
    await user.type(box, 'follow{Enter}up');
    const send = screen.getByRole('button', { name: 'Send' });
    await user.dblClick(send);
    expect(send).toBeDisabled();
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith('follow\nup');
    expect(onStop).not.toHaveBeenCalled();
    expect(document.querySelector('.send-btn.stop')).toBeEnabled();
    await settle();
    expect(box).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    await user.click(document.querySelector('.send-btn.stop'));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('preserves a replacement draft typed while the first send settles', async () => {
    coarsePointer(false);
    const user = userEvent.setup();
    const { onSend, settle } = pendingSend();
    renderComposer({ onSend, draftKey: 'edited-while-sending' });
    const box = screen.getByRole('textbox');
    await user.type(box, 'first{Enter}');
    await user.clear(box);
    await user.type(box, 'second{Enter}');
    expect(onSend).toHaveBeenCalledTimes(1);
    await settle();
    expect(box).toHaveValue('second');
    await user.keyboard('{Enter}');
    expect(onSend.mock.calls.map(([text]) => text)).toEqual(['first', 'second']);
    await settle();
  });

  it('takes the next message once the first send has settled', async () => {
    coarsePointer(false);
    const user = userEvent.setup();
    const { onSend, settle } = pendingSend();
    renderComposer({ onSend, streaming: true, onStop: vi.fn(), draftKey: 'enter-after-settle' });
    const box = screen.getByRole('textbox');

    await user.type(box, 'first{Enter}');
    await settle();
    await user.type(box, 'second{Enter}');
    expect(onSend.mock.calls.map(([text]) => text)).toEqual(['first', 'second']);
  });
});

/* ENG-5823: the project chip under a project's composer carries the host's
   access tag (ProjectsView passes the compact ProjectAccessTag), beside the
   project's name. */
describe('Composer — project access on the chip (ENG-5823)', () => {
  it("shows the host's tag beside the project name", () => {
    const project = { name: '_general-1', display_label: 'My workspace' };
    renderComposer({ project, projects: [project], metaReadOnly: true, metaProjectTag: <span data-testid="chip-tag">Only you</span> });
    const tag = screen.getByTestId('chip-tag');
    expect(tag.closest('.meta-pill')).toHaveTextContent('My workspace');
  });

  it('shows nothing extra without one', () => {
    renderComposer({ metaReadOnly: true });
    expect(screen.queryByTestId('chip-tag')).toBeNull();
  });

  it('can drop the project pill and keep its tag, for a page that is the project', () => {
    const project = { name: '_general-1', display_label: 'My workspace' };
    renderComposer({ project, projects: [project], metaReadOnly: true, metaHideProject: true, metaProjectTag: <span data-testid="chip-tag">Only you</span> });
    expect(screen.queryByText('My workspace')).toBeNull();
    expect(screen.getByTestId('chip-tag')).toBeInTheDocument();
  });
});
