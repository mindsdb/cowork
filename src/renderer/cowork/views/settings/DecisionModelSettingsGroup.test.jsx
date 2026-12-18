import { describe, expect, it, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';

vi.mock('../../api', () => ({ testDecisionModel: vi.fn() }));

import { testDecisionModel } from '../../api';
import DecisionModelSettingsGroup, { mindsDecisionChoices } from './DecisionModelSettingsGroup';

const ADMIN = { canSetDecisionModel: true, decisions: null };

/* The Settings form's draft: what the group sets, it reads back. Another LLM
   provider than MindsHub unless a test says otherwise: on MindsHub there is
   nothing to set up. */
function Form({ initial, onSet = () => {} }) {
  const [settings, setSettings] = useState({ planningProvider: 'anthropic', ...initial });
  const setSetting = (key, value) => {
    onSet(key, value);
    setSettings((prev) => ({ ...prev, [key]: value }));
  };
  return <DecisionModelSettingsGroup settings={settings} setSetting={setSetting} agentLabel="Cowork" />;
}

describe('DecisionModelSettingsGroup', () => {
  beforeEach(() => {
    testDecisionModel.mockReset();
  });

  it('shows only to whoever may change it, as the server says', () => {
    for (const routing of [undefined, null, { decisions: 'own' }, { canSetDecisionModel: false }]) {
      const { container, unmount } = render(<Form initial={{ routing, decisionModelUrl: 'https://decide.example.test/d' }} />);
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
    render(<Form initial={{ routing: ADMIN }} />);
    expect(screen.getByText('Decision model')).toBeInTheDocument();
    expect(screen.getByText(/lets Cowork's browser pick its steps quickly when you don't use MindsHub/)).toBeInTheDocument();
  });

  it('signed in to MindsHub, is just Jev, for everyone, with nothing to set up', () => {
    render(<Form initial={{ routing: { canSetDecisionModel: false }, planningProvider: 'minds-cloud' }} />);
    expect(screen.getByText('Jev')).toBeInTheDocument();
    expect(screen.getByText('Used to route and decide actions in the agent.')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Endpoint URL')).not.toBeInTheDocument();
  });

  it('on MindsHub lists the decision models the server lists, and picking one sets it for every decision', async () => {
    const user = userEvent.setup();
    const onSet = vi.fn();
    const decisionModels = [{ id: 'jev', label: 'jev' }, { id: 'd1.3-ultra', label: 'Liquid d1.3 Ultra' }];
    render(<Form initial={{ routing: { canSetDecisionModel: false }, planningProvider: 'minds-cloud', decisionModels }} onSet={onSet} />);
    const picker = screen.getByRole('combobox');
    expect(picker).toHaveTextContent('Jev');
    await user.click(picker);
    // The server's names, as given.
    await user.click(await screen.findByRole('option', { name: 'Liquid d1.3 Ultra' }));
    expect(onSet).toHaveBeenCalledWith('decisionModel', 'd1.3-ultra');
    expect(screen.getByRole('combobox')).toHaveTextContent('Liquid d1.3 Ultra');
  });

  it('on MindsHub keeps the fields of a decision model the organization already set', () => {
    render(<Form initial={{ routing: ADMIN, planningProvider: 'minds-cloud', decisionModelUrl: 'https://decide.example.test/d' }} />);
    expect(screen.getByLabelText('Endpoint URL')).toHaveValue('https://decide.example.test/d');
    expect(screen.queryByText('Jev')).not.toBeInTheDocument();
  });

  it('follows the MindsHub sign-in it is given over the LLM provider', () => {
    render(<Form initial={{ routing: ADMIN, planningProvider: 'minds-cloud' }} />);
    cleanup();
    render(<DecisionModelSettingsGroup settings={{ routing: ADMIN, planningProvider: 'minds-cloud' }} setSetting={() => {}} mindsConnected={false} embedded />);
    expect(screen.queryByLabelText('Endpoint URL')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(screen.getByLabelText('Endpoint URL')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('edits the endpoint, key and model name in the draft and tests them', async () => {
    const onSet = vi.fn();
    render(<Form initial={{ routing: ADMIN, decisionModelUrl: '', decisionModelApiKey: '', decisionModel: '' }} onSet={onSet} />);
    const test = screen.getByRole('button', { name: 'Test' });
    expect(test).toBeDisabled();
    expect(screen.getByLabelText('Model name')).toHaveAttribute('placeholder', 'jev');
    await userEvent.type(screen.getByLabelText('Endpoint URL'), 'https://decide.example.test/v1/systemone');
    await userEvent.type(screen.getByLabelText('API key'), 'own-key');
    await userEvent.type(screen.getByLabelText('Model name'), 'jev-own');
    expect(onSet).toHaveBeenCalledWith('decisionModelUrl', 'https://decide.example.test/v1/systemone');
    expect(onSet).toHaveBeenCalledWith('decisionModelApiKey', 'own-key');
    expect(onSet).toHaveBeenCalledWith('decisionModel', 'jev-own');

    testDecisionModel.mockResolvedValueOnce({ ok: true, error: null, ms: 42 });
    await userEvent.click(test);
    expect(await screen.findByText('It answered in 42 ms.')).toBeInTheDocument();
    expect(testDecisionModel).toHaveBeenLastCalledWith({
      url: 'https://decide.example.test/v1/systemone', apiKey: 'own-key', model: 'jev-own',
    });

    testDecisionModel.mockResolvedValueOnce({ ok: false, error: 'http_401', ms: 3 });
    await userEvent.click(test);
    expect(await screen.findByText(/didn't answer as expected \(http_401\)/)).toBeInTheDocument();

    testDecisionModel.mockRejectedValueOnce(new Error(''));
    await userEvent.click(test);
    expect(await screen.findByText("Couldn't test the decision model. Try again.")).toBeInTheDocument();
  });

  it('shows a saved key as saved, and tests it without revealing it', async () => {
    testDecisionModel.mockResolvedValue({ ok: true, error: null, ms: 5 });
    render(<Form initial={{ routing: ADMIN, decisionModelUrl: 'https://decide.example.test/d', decisionModelApiKey: '***', decisionModel: 'jev' }} />);
    const key = screen.getByLabelText('API key');
    expect(key).toHaveValue('');
    expect(key).toHaveAttribute('placeholder', 'Saved. Type to replace it.');
    await userEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(testDecisionModel).toHaveBeenCalledWith({ url: 'https://decide.example.test/d', apiKey: '***', model: 'jev' });
  });

  it('removes it in the draft, to save with the form', async () => {
    const onSet = vi.fn();
    render(<Form initial={{ routing: ADMIN, decisionModelUrl: 'https://decide.example.test/d', decisionModelApiKey: '***', decisionModel: 'jev-own' }} onSet={onSet} />);
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(onSet).toHaveBeenCalledWith('decisionModelUrl', '');
    expect(onSet).toHaveBeenCalledWith('decisionModelApiKey', '');
    expect(onSet).toHaveBeenCalledWith('decisionModel', 'jev');
    await waitFor(() => expect(screen.getByLabelText('Endpoint URL')).toHaveValue(''));
    expect(screen.getByLabelText('API key')).not.toHaveAttribute('placeholder', 'Saved. Type to replace it.');
    // Nothing left to remove.
    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
  });
});

describe('mindsDecisionChoices', () => {
  it('is Jev alone when the server lists none (an empty list, a failed call, an older server)', () => {
    for (const decisionModels of [undefined, null, [], 'jev']) {
      expect(mindsDecisionChoices({ decisionModels }, 'Jev')).toEqual({ options: [{ value: 'jev', label: 'Jev' }], value: 'jev' });
    }
  });

  it('defaults to Jev when nothing is chosen, and keeps a choice the list no longer has', () => {
    const decisionModels = [{ id: 'd1.3', label: 'd1.3' }, { id: 'jev', label: 'jev' }];
    expect(mindsDecisionChoices({ decisionModels }, 'Jev')).toEqual({
      options: [{ value: 'd1.3', label: 'd1.3' }, { value: 'jev', label: 'Jev' }], value: 'jev',
    });
    expect(mindsDecisionChoices({ decisionModels, decisionModel: 'd1.3' }).value).toBe('d1.3');
    expect(mindsDecisionChoices({ decisionModels, decisionModel: 'gone-1' }).options[0]).toEqual({ value: 'gone-1', label: 'gone-1' });
  });

  it('shows Jev even when the list leaves it out and nothing is chosen', () => {
    const { options, value } = mindsDecisionChoices({ decisionModels: [{ id: 'd1.3', label: 'Liquid d1.3' }] }, 'Jev');
    expect(value).toBe('jev');
    expect(options.map((o) => o.value)).toEqual(['jev', 'd1.3']);
  });
});
