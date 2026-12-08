import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/deployment', () => ({ PLATFORM_UI: true }));
vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, fetchSkills: vi.fn(async () => ({ skills: [] })) };
});

import Composer from './Composer';
import { ModelEffortPicker } from './ModelEffortPicker';
import { MODEL_ROUTER } from '../lib/modelCatalog';

const astra = { id: 'gpt-6-astra', name: 'GPT-6 Astra' };
const air = { id: 'mindshub_air', name: 'MindsHub Air' };
const models = [air, astra];
const baseMeta = {
  modelEnabled: { [air.id]: true, [astra.id]: true },
  modelEfforts: { [astra.id]: { efforts: ['low', 'medium', 'high'], default: 'high' } },
  planningModel: astra.id,
  planningReasoningEffort: 'medium',
};

function renderComposer(props = {}) {
  return render(<Composer
    onSend={vi.fn()}
    projects={[]}
    models={models}
    model={MODEL_ROUTER}
    modelMeta={baseMeta}
    onModelChange={vi.fn()}
    onEffortChange={vi.fn()}
    onOpenSettings={vi.fn()}
    {...props}
  />);
}

const pill = () => screen.getByRole('combobox', { name: 'Choose model' });

describe('the Model Router pill names the model it will run', () => {
  it('shows the planning model and its effort under Model Router', () => {
    renderComposer();
    expect(pill()).toHaveTextContent('Model Router');
    expect(pill()).toHaveTextContent('GPT-6 Astra · Medium');
    expect(pill()).toHaveAttribute('aria-description', 'Model Router: GPT-6 Astra · Medium');
    expect(pill()).toHaveAttribute('title', 'GPT-6 Astra · Medium');
  });

  it('shows Air when Settings runs Air, so a switch to it is visible', () => {
    renderComposer({ modelMeta: { ...baseMeta, planningModel: air.id } });
    expect(pill()).toHaveTextContent('MindsHub Air');
    expect(pill()).not.toHaveTextContent('GPT-6 Astra');
  });

  it("names the model that answers instead when the balance can't pay for the planning model", () => {
    renderComposer({ modelMeta: { ...baseMeta, modelEnabled: { ...baseMeta.modelEnabled, [astra.id]: false } } });
    expect(pill()).toHaveTextContent('MindsHub Air · GPT-6 Astra needs credits');
    expect(pill()).not.toHaveTextContent('Medium');
  });

  it('says the planning model needs credits when nothing else can run', () => {
    renderComposer({ modelMeta: { ...baseMeta, modelEnabled: { [air.id]: false, [astra.id]: false } } });
    expect(pill()).toHaveTextContent('GPT-6 Astra · Needs credits');
  });

  it('follows a change to the planning model without remounting', () => {
    const { rerender } = renderComposer();
    rerender(<Composer
      onSend={vi.fn()}
      projects={[]}
      models={models}
      model={MODEL_ROUTER}
      modelMeta={{ ...baseMeta, planningReasoningEffort: 'low' }}
      onModelChange={vi.fn()}
      onEffortChange={vi.fn()}
      onOpenSettings={vi.fn()}
    />);
    expect(pill()).toHaveTextContent('GPT-6 Astra · Low');
  });

  it('leaves a specific pick as it was, on one line', () => {
    renderComposer({ model: astra });
    expect(pill()).toHaveTextContent('GPT-6 Astra');
    expect(pill()).not.toHaveTextContent('Model Router');
    expect(pill()).not.toHaveClass('meta-pill-stacked');
    expect(pill()).not.toHaveAttribute('aria-description', expect.stringContaining('·'));
  });

  it('shows Model Router alone when no planning model is known', () => {
    renderComposer({ modelMeta: { ...baseMeta, planningModel: '' } });
    expect(pill()).toHaveTextContent(/^Model Router$/);
    expect(pill()).not.toHaveClass('meta-pill-stacked');
  });

  it('names an effort the task still carries, since the send keeps it', () => {
    renderComposer({ effort: 'high' });
    expect(pill()).toHaveTextContent('GPT-6 Astra · High');
    expect(pill()).toHaveAttribute('aria-description', 'Model Router: GPT-6 Astra · High');
  });

  it("names it in the artifact viewer's chat bar too", () => {
    render(<ModelEffortPicker models={models} modelMeta={baseMeta} model={MODEL_ROUTER} onModelChange={vi.fn()} onEffortChange={vi.fn()} />);
    expect(pill()).toHaveTextContent('GPT-6 Astra · Medium');
  });

  it("names the quick edit's own default in the chat bar, whose Model Router send carries no effort", () => {
    const savedLow = { ...baseMeta, planningReasoningEffort: 'low' };
    render(<ModelEffortPicker models={models} modelMeta={savedLow} model={MODEL_ROUTER} effort="high" onModelChange={vi.fn()} onEffortChange={vi.fn()} />);
    expect(pill()).toHaveTextContent('GPT-6 Astra · Medium');
  });

  it("falls back to the model's own default in the chat bar when it offers no medium", () => {
    const noMedium = {
      ...baseMeta, planningReasoningEffort: 'low',
      modelEfforts: { [astra.id]: { efforts: ['low', 'high'], default: 'high' } },
    };
    render(<ModelEffortPicker models={models} modelMeta={noMedium} model={MODEL_ROUTER} onModelChange={vi.fn()} onEffortChange={vi.fn()} />);
    expect(pill()).toHaveTextContent('GPT-6 Astra · High');
  });
});
