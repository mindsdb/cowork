import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FactoryHealthBridge } from '../../../../shared/factory-cli';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useState } from 'react';
import type { FactoryStartPick } from '../../../../shared/factory-contract';
import { changeLocale } from '../../../lib/i18n';
import { codingApi } from '../../code/api';
import { holdsSuggestion, type SuggestedPick } from './suggestedPick';
import { claudeCodeModels, DEFAULT_START_PICK, offeredPick, StartPicks, supportedStartPick, type StartCatalog } from './StartPicks';

vi.mock('../../code/api', () => ({ codingApi: { models: vi.fn() } }));
/* No shell bridge unless a test gives one, as in the web build. */
const health = vi.hoisted(() => ({ bridge: null as FactoryHealthBridge | null }));
vi.mock('../../../platform/host', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../platform/host')>();
  return { ...actual, host: { ...actual.host, get factoryHealth() { return health.bridge; } } };
});

const engine = { ...DEFAULT_START_PICK, harness: 'codex_engine' } as const;
const modelMeta = {
  engineCatalog: { defaultModel: 'gpt-5.6-sol', models: [{ id: 'gpt', name: 'GPT' }] },
  modelEfforts: { gpt: { efforts: ['low', 'high'] } },
};
const props = {
  fixedHarness: true, supported: true, engineSupported: true, flexibleUltracode: true, disabled: false,
  pick: engine, modelMeta, onChange: vi.fn(),
} as const;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(codingApi.models).mockResolvedValue({ items: [] });
  health.bridge = null;
});

it.each(['kind', 'defaults'] as const)('offers only the coding default model’s efforts in %s settings', async settings => {
  const user = userEvent.setup();
  render(<StartPicks {...props} settings={settings} />);
  await user.click(screen.getByRole('button', { name: 'Effort' }));
  expect(screen.queryByRole('menuitemradio', { name: 'Xhigh' })).toBeNull();
  await user.click(await screen.findByRole('menuitemradio', { name: 'High' }));
  expect(props.onChange).toHaveBeenCalledWith({ ...engine, effort: 'high' });
});

it('drops incompatible effort when the user clears the Codex model', async () => {
  const user = userEvent.setup();
  render(<StartPicks {...props} settings="kind" pick={{ ...engine, model: 'gpt-sol-6-1', effort: 'xhigh' }} />);
  await user.click(screen.getByRole('combobox', { name: 'Model' }));
  await user.click(await screen.findByRole('option', { name: 'Default model' }));
  expect(props.onChange).toHaveBeenCalledWith(engine);
});

it('hides effort for a listed default model with no advertised levels', () => {
  render(<StartPicks {...props} settings="defaults" modelMeta={{ engineCatalog: modelMeta.engineCatalog }} />);
  expect(screen.queryByRole('button', { name: 'Effort' })).toBeNull();
});

it.each([undefined, { gpt: { efforts: ['high', 'max', 'ultra'] } }])('keeps the default effort editable on a stored list (held efforts: %j)', async heldEfforts => {
  const user = userEvent.setup();
  render(<StartPicks {...props} settings="defaults" modelMeta={{
    modelEfforts: heldEfforts, engineCatalog: { ...modelMeta.engineCatalog, source: 'stored' },
  }} />);
  await user.click(screen.getByRole('button', { name: 'Effort' }));
  expect(screen.queryByRole('menuitemradio', { name: 'Max' })).toBeNull();
  expect(screen.queryByRole('menuitemradio', { name: 'Ultra' })).toBeNull();
  await user.click(await screen.findByRole('menuitemradio', { name: 'Xhigh' }));
  expect(props.onChange).toHaveBeenCalledWith({ ...engine, effort: 'xhigh' });
});

it('retries a failed Codex catalog read when the user reopens the model menu', async () => {
  const user = userEvent.setup();
  vi.mocked(codingApi.models).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ items: ['test-model'] });
  render(<StartPicks {...props} settings="kind" models={[{ id: 'test-model', name: 'Recovered model' }]} />);
  expect(codingApi.models).not.toHaveBeenCalled();
  const model = screen.getByRole('combobox', { name: 'Model' });
  await user.click(model);
  expect(await screen.findByText("Couldn't load models")).toBeVisible();
  await user.keyboard('{Escape}');
  await user.click(model);
  expect(await screen.findByRole('option', { name: 'Recovered model' })).toBeVisible();
  expect(screen.queryByText("Couldn't load models")).toBeNull();
});

it('displays custom Claude model names and announces the selected effort with Ultracode', () => {
  render(<StartPicks {...props} settings="kind" pick={{ model: 'constructor', effort: 'high', ultracode: true }} />);
  expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('constructor');
  expect(screen.getByRole('button', { name: 'Effort' })).toHaveAccessibleDescription('Selected: High · Ultracode');
});

const composerProps = { agent: 'Coordinator', pick: DEFAULT_START_PICK, onChange: vi.fn(), supported: true, disabled: false, flexibleUltracode: true };

/* MindsHub's catalog, as `/settings/recommended-models` relays it: each moving
   alias beside its pinned versions, with the provider and family of each. */
const levels = { efforts: ['low', 'medium', 'high', 'xhigh', 'max'] };
const hubIds = ['mindshub_air', 'sonnet', 'sonnet-5-5', 'sonnet-5', 'opus', 'opus-5-5', 'opus-5', 'fable', 'fable-5-1', 'fable-5-2', 'fable-5',
  'haiku', 'haiku-4-5', 'haiku-5-5', 'gpt-sol', 'gpt-sol-6-1'];
const hubNames: Record<string, string> = {
  mindshub_air: 'MindsHub Air', sonnet: 'Claude Sonnet', 'sonnet-5-5': 'Claude Sonnet 5.5', 'sonnet-5': 'Claude Sonnet 5',
  opus: 'Claude Opus', 'opus-5-5': 'Claude Opus 5.5', 'opus-5': 'Claude Opus 5', fable: 'Claude Fable', 'fable-5-1': 'Claude Fable 5.1',
  'fable-5-2': 'Claude Fable 5.2', 'fable-5': 'Claude Fable 5', haiku: 'Claude Haiku', 'haiku-4-5': 'Claude Haiku 4.5',
  'haiku-5-5': 'Claude Haiku 5.5', 'gpt-sol': 'GPT Sol', 'gpt-sol-6-1': 'GPT-6.1 Sol',
};
const hubModels = hubIds.map(id => ({ id, name: hubNames[id] }));
const hubMeta = {
  modelProviders: Object.fromEntries(hubIds.map(id => [id, id.startsWith('gpt') ? 'openai' : 'anthropic'])),
  modelFamilies: Object.fromEntries(hubIds.filter(id => id !== 'mindshub_air').map(id => [id, id.replace(/-\d.*$/, '')])),
  modelEfforts: Object.fromEntries(hubIds.filter(id => id !== 'mindshub_air').map(id => [id, levels])),
};

const storedEngineMeta = {
  engineCatalog: { defaultModel: 'known-model', models: [], source: 'stored' as const },
  modelEfforts: { 'known-model': { efforts: ['high', 'max', 'ultra'] } },
};

it.each([
  ['gpt-sol-6-1', undefined, ['Low', 'Medium', 'High', 'Xhigh']],
  ['unknown-model', undefined, []],
  ['known-model', storedEngineMeta, ['High']],
] as const)('only offers supported efforts when %s lacks a live catalog entry', async (model, meta, expected) => {
  render(<StartPicks {...composerProps} engineSupported pick={{ ...engine, model }} modelMeta={meta} />);
  const button = screen.queryByRole('button', { name: 'Effort' });
  if (!expected.length) {
    expect(button).toBeNull();
    return;
  }
  await userEvent.click(button!);
  expect(screen.getAllByRole('menuitemradio').map(row => row.textContent)).toEqual(['Default effort', ...expected]);
});

/* A kind's Anton row in Settings › Factory › Kinds may name any model. */
describe("Anton's effort without the model in the catalog", () => {
  const anton = { ...DEFAULT_START_PICK, harness: 'anton' } as const;
  it.each<[string, StartCatalog['modelMeta']]>([
    ['offline', undefined],
    ['listing other models', { modelEfforts: { 'sonnet-5-5': { efforts: ['low', 'medium'] } } }],
  ])('keeps and offers the pick’s own effort with the catalog %s', async (_case, meta) => {
    const pick = { ...anton, model: 'gpt-6-luna', effort: 'high' };
    expect(supportedStartPick(pick, meta, false)).toEqual(pick);
    render(<StartPicks {...props} pick={pick} modelMeta={meta} />);
    await userEvent.click(screen.getByRole('button', { name: 'Effort' }));
    expect(screen.getAllByRole('menuitemradio').map(row => row.textContent)).toEqual(['Default effort', 'High']);
  });

  it('offers no effort for a model the catalog lists with none', () => {
    const pick = { ...anton, model: 'gpt-6-luna', effort: 'high' };
    expect(supportedStartPick(pick, { modelEfforts: { 'gpt-6-luna': { efforts: [] } } }, false)).toEqual({ ...pick, effort: null });
  });

  /* General's shipped Anton row requests medium, so Default effort can be
     undone offline. */
  it.each<[string | null, string[]]>([
    [null, ['Medium']],
    ['medium', ['Medium']],
    ['high', ['Medium', 'High']],
  ])('offers medium offline for General’s model with the pick’s effort %s', async (effort, expected) => {
    const pick = { ...anton, model: 'sonnet-5-5', effort };
    expect(supportedStartPick(pick, undefined, false)).toEqual(pick);
    render(<StartPicks {...props} pick={pick} modelMeta={undefined} />);
    await userEvent.click(screen.getByRole('button', { name: 'Effort' }));
    expect(screen.getAllByRole('menuitemradio').map(row => row.textContent)).toEqual(['Default effort', ...expected]);
  });
});

describe('claudeCodeModels', () => {
  it('names the newest pinned model of each Claude family in Claude Code\'s order, under the id it launches', () => {
    expect([...claudeCodeModels(hubModels, hubMeta)]).toEqual([
      ['claude-opus-5-5', 'Opus 5.5'], ['claude-fable-5-2', 'Fable 5.2'], ['claude-sonnet-5-5', 'Sonnet 5.5'], ['claude-haiku-5-5', 'Haiku 5.5'],
    ]);
  });

  it('keeps the newest of a provider\'s own Claude ids, and finds none in a catalog of aliases and other makers', () => {
    const own = [{ id: 'claude-opus-4-7', name: 'Claude Opus 4.7' }, { id: 'claude-opus-4-8', name: 'Claude Opus 4.8' },
      { id: 'claude-haiku-4-5-20251001', name: 'Claude Haiku 4.5' }, { id: 'gpt-5.5', name: 'GPT-5.5' }];
    expect([...claudeCodeModels(own, {})]).toEqual([['claude-opus-4-8', 'Opus 4.8'], ['claude-haiku-4-5-20251001', 'Haiku 4.5']]);
    const aliasesOnly = hubModels.filter(({ id }) => !/\d/.test(id));
    expect(claudeCodeModels(aliasesOnly, hubMeta).size).toBe(0);
  });
});

describe('Claude Code\'s model menu with MindsHub\'s catalog', () => {
  const mindshub = { ...DEFAULT_START_PICK, launch_mode: 'mindshub' } as const;
  const claudeProps = { ...composerProps, models: hubModels, modelMeta: hubMeta, pick: mindshub };
  const rows = () => within(screen.getByRole('listbox')).getAllByRole('option');

  it('lists each family\'s newest model by name, shows a prefilled one once with the check, and no alias', async () => {
    const user = userEvent.setup();
    render(<StartPicks {...claudeProps} pick={{ ...mindshub, model: 'claude-opus-5-5' }} />);
    const model = screen.getByRole('combobox', { name: 'Model' });
    expect(model).toHaveTextContent(/^Opus 5\.5$/);
    await user.click(model);
    expect(rows().map(row => row.textContent)).toEqual(['Default model', 'Opus 5.5', 'Fable 5.2', 'Sonnet 5.5', 'Haiku 5.5']);
    expect(screen.getByRole('option', { name: 'Opus 5.5' })).toHaveAttribute('aria-selected', 'true');
  });

  it('launches a pick under Claude Code\'s id, and keeps the efforts the catalog lists for it', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(<StartPicks {...claudeProps} onChange={onChange} />);
    await user.click(screen.getByRole('combobox', { name: 'Model' }));
    await user.click(screen.getByRole('option', { name: 'Sonnet 5.5' }));
    expect(onChange).toHaveBeenLastCalledWith({ ...mindshub, model: 'claude-sonnet-5-5' });
    const meta = { ...hubMeta, modelEfforts: { ...hubMeta.modelEfforts, 'sonnet-5-5': { efforts: [...levels.efforts, 'ultra'] } } };
    rerender(<StartPicks {...claudeProps} modelMeta={meta} onChange={onChange} pick={{ ...mindshub, model: 'claude-sonnet-5-5' }} />);
    await user.click(screen.getByRole('button', { name: 'Effort' }));
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent)).toEqual(['Default effort', 'Low', 'Medium', 'High', 'Xhigh', 'Max']);
  });

  it('keeps a personal pin beside the four families and sends the alias even when MindsHub lists an older model', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const pick = { ...DEFAULT_START_PICK, model: 'claude-opus-5-4', effort: 'high' };
    render(<StartPicks {...claudeProps} pick={pick} onChange={onChange} />);
    const model = screen.getByRole('combobox', { name: 'Model' });
    expect(model).toHaveTextContent('Opus 5.4');
    await user.click(model);
    expect(rows().map(row => row.textContent)).toEqual(['Default model', 'Opus 5.4', 'Fable', 'Opus', 'Sonnet', 'Haiku']);
    await user.click(screen.getByRole('option', { name: 'Sonnet' }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ ...pick, model: 'sonnet' });
  });

  it('keeps a planning provider’s newer Sonnet out of the Claude MindsHub menu', async () => {
    const models = [{ id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6' }, ...hubModels];
    render(<StartPicks {...claudeProps} models={models} modelMeta={{ ...hubMeta, engineCatalog: { defaultModel: 'opus', models: hubModels } }} />);
    await userEvent.click(screen.getByRole('combobox', { name: 'Model' }));
    expect(rows().map(row => row.textContent)).toEqual(['Default model', 'Opus 5.5', 'Fable 5.2', 'Sonnet 5.5', 'Haiku 5.5']);
  });

  it('shows an old MindsHub pin on the pill without offering it, unavailable models or custom ids', async () => {
    render(<StartPicks {...claudeProps} settings="kind" pick={{ ...mindshub, model: 'claude-opus-5-4' }}
      modelMeta={{ ...hubMeta, modelEnabled: { 'sonnet-5-5': false, 'sonnet-5': false } }} />);
    const model = screen.getByRole('combobox', { name: 'Model' });
    expect(model).toHaveTextContent('Opus 5.4');
    await userEvent.click(model);
    expect(rows().map(row => row.textContent)).toEqual(['Default model', 'Opus 5.5', 'Fable 5.2', 'Haiku 5.5']);
  });

  it('keeps a cold MindsHub alias on the pill without offering personal aliases in its menu', async () => {
    render(<StartPicks {...composerProps} pick={{ ...mindshub, model: 'opus' }} />);
    const model = screen.getByRole('combobox', { name: 'Model' });
    expect(model).toHaveTextContent('Opus');
    await userEvent.click(model);
    expect(rows().map(row => row.textContent)).toEqual(['Default model']);
  });

  it('offers all four personal aliases when the catalog has no Claude model', async () => {
    const user = userEvent.setup();
    render(<StartPicks {...composerProps} models={[{ id: 'gpt-sol-6-1', name: 'GPT-6.1 Sol' }]} modelMeta={{ modelProviders: { 'gpt-sol-6-1': 'openai' } }} />);
    await user.click(screen.getByRole('combobox', { name: 'Model' }));
    expect(rows().map(row => row.textContent)).toEqual(['Default model', 'Fable', 'Opus', 'Sonnet', 'Haiku']);
  });
});

describe('StartPicks', () => {
  it('names whose sign-in runs the harness, keeps "Agents" for screen readers, and an unset effort "Effort"', () => {
    render(<StartPicks {...composerProps} />);
    const harness = screen.getByRole('button', { name: 'Agents Claude · your sign-in' });
    expect(within(harness).getByText('Agents')).toHaveClass('sr-only');
    expect(within(harness).getByText('Claude · your sign-in')).toBeVisible();
    expect(harness).not.toHaveClass('whitespace-nowrap');
    expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent(/^Effort$/);
    expect(screen.getByRole('combobox', { name: 'Model' })).not.toHaveClass('min-w-0');
  });

  it('keeps a narrow composer to short labels, with the full entries in the menus', async () => {
    /* The harness menu opens as wide as the composer around it. */
    render(<div className="composer-frame"><StartPicks {...composerProps} compact /></div>);
    const harness = screen.getByRole('button', { name: 'Agents Claude · your sign-in' });
    expect(within(harness).getByText('Agents')).toHaveClass('sr-only');
    expect(within(harness).getByText('Claude · your sign-in')).not.toHaveClass('sr-only');
    expect(harness).toHaveClass('whitespace-nowrap');
    expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent(/^Effort$/);
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent(/^Model$/);
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveClass('min-w-0');

    await userEvent.click(harness);
    const menu = await screen.findByRole('menu', { name: 'Who runs Coordinator' });
    const row = within(menu).getByRole('menuitemradio', { name: 'Claude · your sign-in' });
    expect(row).toHaveAttribute('aria-checked', 'true');
    expect(row).toHaveTextContent('your Claude plan');
    expect(row).not.toHaveAttribute('title');
    expect(row).toHaveAccessibleDescription('your Claude plan Runs your own Claude Code in a terminal, on your own sign-in. Sign-in can’t be checked');
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Effort' }));
    expect(screen.getByRole('menuitemradio', { name: 'Default effort' })).toHaveAttribute('aria-checked', 'true');
  });

  /* The board's 28px pill with no border is Cowork's .meta-pill, which no class or stylesheet of the picks may outrank. */
  it("draws every pick in a composer's toolbar as Cowork's own pill, and keeps the start card's bordered model pick", () => {
    const { rerender } = render(<StartPicks {...composerProps} inComposer />);
    const picks = () => [screen.getByRole('button', { name: /^Agents/ }), screen.getByRole('combobox', { name: 'Model' }), screen.getByRole('button', { name: 'Effort' })];
    for (const pick of picks()) {
      expect(pick).toHaveClass('meta-pill');
      expect(pick.className).not.toMatch(/(?:^|\s)(?:border|bg-|rounded|text-|p[xy]?-|h-)/);
    }
    rerender(<StartPicks {...composerProps} />);
    expect(picks()[1]).toHaveClass('border');
    expect(picks()[1]).not.toHaveClass('meta-pill');
    const css = readFileSync(join(__dirname, 'start-box.css'), 'utf8');
    expect(css).not.toContain('factory-coordinator-picks');
  });

  it('shows "Agents" in a narrow composer while no harness can run', () => {
    render(<StartPicks {...composerProps} supported={false} compact />);
    const harness = screen.getByRole('button', { name: 'Agents' });
    expect(within(harness).getByText('Agents')).not.toHaveClass('sr-only');
    expect(harness).toBeDisabled();
  });

  it('names a picked effort the same way in either composer', () => {
    const { rerender } = render(<StartPicks {...composerProps} pick={{ ...DEFAULT_START_PICK, effort: 'high' }} compact />);
    expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent(/^High$/);
    rerender(<StartPicks {...composerProps} pick={{ ...DEFAULT_START_PICK, effort: 'high' }} />);
    expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent(/^High$/);
  });
});

describe('a running agent’s picks (harnessLocked)', () => {
  const running = { ...composerProps, agent: 'Build', harnessLocked: true, models: hubModels, modelMeta: hubMeta };

  it('keeps a running MindsHub pin visible and disables its empty model menu until releases arrive', async () => {
    const pick = { harness: 'claude_code', launch_mode: 'mindshub', model: 'claude-opus-5-4', effort: 'high', ultracode: false } as const;
    const view = render(<StartPicks {...running} pick={pick} models={[]} />);
    const model = screen.getByRole('combobox', { name: 'Model' });
    expect(model).toHaveTextContent('Opus 5.4');
    expect(model).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Effort' })).toBeEnabled();
    view.rerender(<StartPicks {...running} pick={pick} />);
    expect(model).toBeEnabled();
    await userEvent.click(model);
    expect(screen.getByRole('option', { name: 'Opus 5.5' })).toBeVisible();
    expect(screen.queryByRole('option', { name: 'Opus 5.4' })).toBeNull();
  });

  it('shows the harness as the agent’s own pill, which opens no menu, then the model and the effort', async () => {
    const { container } = render(<StartPicks {...running}
      pick={{ harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false }} />);
    expect(screen.queryByRole('button', { name: /Agents/ })).toBeNull();
    const pill = container.querySelector('.harness-menu-trigger')!;
    expect(pill.tagName).toBe('SPAN');
    expect(within(pill as HTMLElement).getByText('Agents')).toHaveClass('sr-only');
    expect(pill).toHaveTextContent('Claude · your sign-in');
    await userEvent.click(pill);
    expect(screen.queryByRole('menu')).toBeNull();
    const model = screen.getByRole('combobox', { name: 'Model' });
    const effort = screen.getByRole('button', { name: 'Effort' });
    expect(pill.compareDocumentPosition(model) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(model.compareDocumentPosition(effort) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  /* The sidecar refuses any other effort with 422, so a running Claude Code
     agent's menu holds the levels a start offers its model, and no more. */
  it('offers a running Claude Code agent only the efforts Claude Code takes', async () => {
    render(<StartPicks {...running} pick={{ harness: 'claude_code', model: 'claude-opus-5-5', effort: 'high', ultracode: false }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Effort' }));
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent)).toEqual(['Default effort', 'Low', 'Medium', 'High', 'Xhigh', 'Max']);
  });

  it('names a Codex tab’s own sign-in, and offers it no Ultracode', async () => {
    const { container } = render(<StartPicks {...running} pick={{ harness: 'codex_tab', model: null, effort: 'xhigh', ultracode: false }} />);
    expect(container.querySelector('.harness-menu-trigger')).toHaveTextContent('Codex · your sign-in');
    expect(screen.queryByRole('switch', { name: 'Ultracode' })).toBeNull();
  });

  /* A null model keeps the agent's own, so a pick can't go back to the
     default model once it names one. A null effort is Default effort. */
  it('offers “Default model” only while the pick holds none, and “Default effort” always', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const pick = { harness: 'claude_code' as const, model: 'claude-opus-5-5', effort: 'high', ultracode: false };
    const { rerender } = render(<StartPicks {...running} pick={pick} onChange={onChange} />);
    await user.click(screen.getByRole('combobox', { name: 'Model' }));
    expect(screen.queryByRole('option', { name: 'Default model' })).toBeNull();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Effort' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Default effort' }));
    expect(onChange).toHaveBeenLastCalledWith({ ...pick, effort: null });
    rerender(<StartPicks {...running} pick={{ harness: 'claude_code', model: null, effort: null, ultracode: false }} />);
    await user.click(screen.getByRole('combobox', { name: 'Model' }));
    expect(screen.getByRole('option', { name: 'Default model' })).toBeVisible();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Effort' }));
    expect(screen.getByRole('menuitemradio', { name: 'Default effort' })).toBeVisible();
  });

  /* A null effort is Default effort, so a level the agent's model doesn't
     take, as /effort typed in a Haiku agent's Terminal leaves on its row,
     can be cleared. */
  it('offers “Default effort” for a model that takes no level, and picks it as a null effort', async () => {
    const onChange = vi.fn();
    const meta = { ...hubMeta, modelEfforts: { ...hubMeta.modelEfforts, 'haiku-5-5': { efforts: [] } } };
    const pick = { harness: 'claude_code' as const, model: 'claude-haiku-5-5', effort: 'high', ultracode: false };
    const { rerender } = render(<StartPicks {...running} modelMeta={meta} pick={pick} onChange={onChange} />);
    await userEvent.click(screen.getByRole('button', { name: 'Effort' }));
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent)).toEqual(['Default effort']);
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Default effort' }));
    expect(onChange).toHaveBeenLastCalledWith({ ...pick, effort: null });
    rerender(<StartPicks {...running} modelMeta={meta} pick={{ ...pick, effort: null }} onChange={onChange} />);
    expect(screen.getByRole('button', { name: 'Effort' })).toHaveAccessibleDescription('Selected: Default effort');
  });

  it('turns Ultracode on with its switch after Effort, which alone names it, so the pill reads “Xhigh”', async () => {
    const onChange = vi.fn();
    const pick = { harness: 'claude_code' as const, model: 'claude-opus-5-5', effort: 'xhigh', ultracode: false };
    const { rerender } = render(<StartPicks {...running} pick={pick} onChange={onChange} />);
    const ultracode = screen.getByRole('switch', { name: 'Ultracode' });
    expect(ultracode).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('button', { name: 'Effort' }).compareDocumentPosition(ultracode) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Effort' }));
    expect(screen.queryByRole('menuitemcheckbox')).toBeNull();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(ultracode);
    expect(onChange).toHaveBeenLastCalledWith({ ...pick, ultracode: true });
    rerender(<StartPicks {...running} pick={{ ...pick, ultracode: true }} onChange={onChange} />);
    expect(screen.getByRole('switch', { name: 'Ultracode' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent(/^Xhigh$/);
  });

  it('keeps “· Ultracode” on the effort pill where no switch shows it', () => {
    render(<StartPicks {...running} flexibleUltracode={false}
      pick={{ harness: 'claude_code', model: 'claude-opus-5-5', effort: 'high', ultracode: true }} />);
    expect(screen.queryByRole('switch', { name: 'Ultracode' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent(/^High · Ultracode$/);
  });

  it('turns the Ultracode switch off with the model and effort', () => {
    render(<StartPicks {...running} disabled pick={{ harness: 'claude_code', model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true }} />);
    expect(screen.getByRole('button', { name: 'Effort' })).toBeDisabled();
    expect(screen.getByRole('switch', { name: 'Ultracode' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('turns the model and effort off while disabled, as a Codex tab’s are', () => {
    render(<StartPicks {...running} disabled pick={{ harness: 'codex_tab', model: 'gpt-5.5', effort: 'high', ultracode: false }} />);
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Effort' })).toBeDisabled();
  });
});

describe('the two layouts', () => {
  it('keeps the Start box a row of pills: the harness menu, Model, Effort and the Ultracode switch, with no panel rows', async () => {
    const pick = { harness: 'claude_code' as const, model: 'opus', effort: 'xhigh', ultracode: false };
    const { container } = render(<div className="composer-frame"><StartPicks {...composerProps} pick={pick} /></div>);
    expect(screen.getAllByRole('button').map(button => button.getAttribute('aria-label') ?? button.textContent))
      .toEqual(['Agents Claude · your sign-in', 'Effort']);
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeVisible();
    expect(screen.getByRole('switch', { name: 'Ultracode' })).toBeVisible();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(container.querySelector('dl, hr')).toBeNull();
  });

  it('stacks the panel: "Who runs …" and its rows, a rule, then Model, Effort and Ultracode on labeled rows', () => {
    const pick = { harness: 'claude_code' as const, model: 'opus', effort: 'xhigh', ultracode: true };
    const { container } = render(<StartPicks {...composerProps} layout="panel" agent="Build" pick={pick} engineSupported />);
    expect(screen.queryByRole('button', { name: /^Agents/ })).toBeNull();
    expect(within(screen.getByRole('radiogroup', { name: 'Who runs Build' })).getAllByRole('radio').map(radio => radio.getAttribute('aria-label')))
      .toEqual(['Claude · your sign-in', 'Claude · MindsHub', 'Codex · MindsHub', 'Codex · your sign-in', 'Anton']);
    expect(container.querySelector('hr')).not.toBeNull();
    expect(screen.getAllByRole('term').map(term => term.textContent)).toEqual(['Model', 'Effort', 'Ultracode']);
    expect(screen.getByRole('switch', { name: 'Ultracode' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent(/^Xhigh$/);
  });
});

describe("the user's own Codex", () => {
  const tab = { ...DEFAULT_START_PICK, harness: 'codex_tab' } as const;

  it('offers "Codex · your sign-in" where terminal tabs run, and starts it on its own defaults', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<div className="composer-frame"><StartPicks {...composerProps} engineSupported onChange={onChange} /></div>);
    await user.click(screen.getByRole('button', { name: 'Agents Claude · your sign-in' }));
    const menu = await screen.findByRole('menu', { name: 'Who runs Coordinator' });
    expect(within(menu).getAllByRole('menuitemradio').map(row => row.getAttribute('aria-label')))
      .toEqual(['Claude · your sign-in', 'Claude · MindsHub', 'Codex · MindsHub', 'Codex · your sign-in', 'Anton']);
    const own = within(menu).getByRole('menuitemradio', { name: 'Codex · your sign-in' });
    expect(own).toHaveTextContent('your ChatGPT plan or key');
    expect(own).not.toHaveAttribute('title');
    expect(own).toHaveAccessibleDescription('your ChatGPT plan or key Runs your own Codex CLI in a terminal, on your ChatGPT plan or OpenAI key. Sign-in can’t be checked');
    await user.click(own);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(tab);
  });

  it.each([
    ['without terminal tabs', { supported: false }],
    ['where the sidecar runs the start on Claude Code alone', { codexTab: false }],
  ])('leaves it out %s', async (_label, limits) => {
    const user = userEvent.setup();
    render(<div className="composer-frame"><StartPicks {...composerProps} engineSupported {...limits} /></div>);
    await user.click(screen.getByRole('button', { name: /^Agents/ }));
    const menu = await screen.findByRole('menu', { name: 'Who runs Coordinator' });
    expect(within(menu).queryByRole('menuitemradio', { name: 'Codex · your sign-in' })).toBeNull();
    expect(within(menu).getByRole('menuitemradio', { name: /^Codex/ })).toBeVisible();
  });

  it("offers Codex's own default model and every Codex effort, with no Ultracode", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<StartPicks {...composerProps} models={hubModels} modelMeta={hubMeta} pick={tab} onChange={onChange} />);
    expect(screen.getByRole('button', { name: 'Agents Codex · your sign-in' })).toBeVisible();
    await user.click(screen.getByRole('combobox', { name: 'Model' }));
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map(row => row.textContent)).toEqual(['Default model']);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Effort' }));
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent))
      .toEqual(['Default effort', 'Low', 'Medium', 'High', 'Xhigh', 'Max', 'Ultra']);
    expect(screen.queryByRole('switch', { name: 'Ultracode' })).toBeNull();
    await user.click(screen.getByRole('menuitemradio', { name: 'Ultra' }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ ...tab, effort: 'ultra' });
  });

  it("keeps a proposed model, and the Codex efforts the catalog lists for it", async () => {
    const user = userEvent.setup();
    const pick = { ...tab, model: 'gpt-sol-6-1' };
    render(<StartPicks {...composerProps} models={hubModels} modelMeta={hubMeta} pick={pick} />);
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('GPT');
    await user.click(screen.getByRole('button', { name: 'Effort' }));
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent))
      .toEqual(['Default effort', 'Low', 'Medium', 'High', 'Xhigh', 'Max']);
  });

  it('drops Ultracode from a pick switched to Codex', () => {
    expect(supportedStartPick({ ...tab, effort: 'xhigh', ultracode: true }, undefined, true)).toEqual({ ...tab, effort: 'xhigh' });
  });
});

describe("the user's own Codex with the models it ships with", () => {
  const tab = { ...DEFAULT_START_PICK, harness: 'codex_tab' } as const;
  const bundled = [
    { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
    { id: 'gpt-6-luna', name: 'GPT-6-Luna', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  ] as const;
  const rows = () => within(screen.getByRole('listbox')).getAllByRole('option').map(row => row.textContent);
  const efforts = () => screen.getAllByRole('menuitemradio').map(item => item.textContent);

  /* A shell whose `codexModels` answers as given; null leaves the member out,
     as an older shell does. */
  function shell(codexModels: FactoryHealthBridge['codexModels'] | null = vi.fn(async () => ({ kind: 'models' as const, models: bundled }))) {
    const cliVersions = vi.fn(async () => ({ claude: { kind: 'not_installed' as const }, codex: { kind: 'version' as const, version: '0.175.0' } }));
    health.bridge = codexModels ? { cliVersions, codexModels } : { cliVersions };
    return { codexModels };
  }

  it("lists them in Codex's order below Codex's own default, read once as the Start box opens", async () => {
    const user = userEvent.setup();
    const { codexModels } = shell();
    render(<StartPicks {...composerProps} models={hubModels} modelMeta={hubMeta} pick={tab} />);
    await user.click(screen.getByRole('combobox', { name: 'Model' }));
    await waitFor(() => expect(rows()).toEqual(['Default model', 'GPT-6.2-Sol', 'GPT-6-Luna']));
    expect(codexModels).toHaveBeenCalledOnce();
  });

  it("launches a listed model under Codex's id, and offers the efforts Codex lists for it", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    shell();
    const { rerender } = render(<StartPicks {...composerProps} pick={tab} onChange={onChange} />);
    await user.click(screen.getByRole('combobox', { name: 'Model' }));
    await user.click(await screen.findByRole('option', { name: 'GPT-6-Luna' }));
    expect(onChange).toHaveBeenLastCalledWith({ ...tab, model: 'gpt-6-luna' });
    rerender(<StartPicks {...composerProps} pick={{ ...tab, model: 'gpt-6-luna' }} onChange={onChange} />);
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('GPT-6-Luna');
    await user.click(screen.getByRole('button', { name: 'Effort' }));
    expect(efforts()).toEqual(['Default effort', 'Low', 'Medium', 'High', 'Xhigh', 'Max']);
  });

  it("clears an effort the newly picked model doesn't offer, and keeps one it does", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    shell();
    const { rerender } = render(<StartPicks {...composerProps} pick={{ ...tab, model: 'gpt-6.2-sol', effort: 'ultra' }} onChange={onChange} />);
    await user.click(screen.getByRole('combobox', { name: 'Model' }));
    await user.click(await screen.findByRole('option', { name: 'GPT-6-Luna' }));
    expect(onChange).toHaveBeenLastCalledWith({ ...tab, model: 'gpt-6-luna', effort: null });
    rerender(<StartPicks {...composerProps} pick={{ ...tab, model: 'gpt-6.2-sol', effort: 'max' }} onChange={onChange} />);
    await user.click(screen.getByRole('combobox', { name: 'Model' }));
    await user.click(await screen.findByRole('option', { name: 'GPT-6-Luna' }));
    expect(onChange).toHaveBeenLastCalledWith({ ...tab, model: 'gpt-6-luna', effort: 'max' });
  });

  it("takes Codex's levels for a model it lists over MindsHub's for the same id", () => {
    const pick = { ...tab, model: 'gpt-6-luna', effort: 'ultra' } as const;
    const hub = { modelEfforts: { 'gpt-6-luna': { efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] } } };
    expect(supportedStartPick(pick, hub, true, 'start', bundled)).toEqual({ ...pick, effort: null });
    expect(supportedStartPick(pick, hub, true, 'start')).toBe(pick);
  });

  it("keeps a pick's model that Codex doesn't list, after the listed ones", async () => {
    const user = userEvent.setup();
    shell();
    render(<StartPicks {...composerProps} pick={{ ...tab, model: 'gpt-team-preview' }} />);
    await user.click(screen.getByRole('combobox', { name: 'Model' }));
    await waitFor(() => expect(rows()).toEqual(['Default model', 'GPT-6.2-Sol', 'GPT-6-Luna', 'GPT Team Preview']));
    expect(screen.getByRole('option', { name: 'GPT Team Preview' })).toHaveAttribute('aria-selected', 'true');
  });

  it.each([
    ['the read fails', () => vi.fn(async () => ({ kind: 'failed' as const }))],
    ['codex is not installed', () => vi.fn(async () => ({ kind: 'not_installed' as const }))],
    ['the call rejects, as a shell without the handler does', () => vi.fn(async () => { throw new Error('No handler registered'); })],
    ['the shell predates the read', () => null],
  ])("offers only Codex's own default and every effort when %s", async (_label, answer) => {
    const user = userEvent.setup();
    const { codexModels } = shell(answer());
    render(<StartPicks {...composerProps} pick={tab} />);
    if (codexModels) await waitFor(() => expect(codexModels).toHaveBeenCalledOnce());
    await user.click(screen.getByRole('combobox', { name: 'Model' }));
    expect(rows()).toEqual(['Default model']);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Effort' }));
    expect(efforts()).toEqual(['Default effort', 'Low', 'Medium', 'High', 'Xhigh', 'Max', 'Ultra']);
  });

  it('reads nothing for another harness', () => {
    const { codexModels } = shell();
    render(<StartPicks {...composerProps} pick={DEFAULT_START_PICK} />);
    render(<StartPicks {...composerProps} pick={{ ...DEFAULT_START_PICK, harness: 'codex_engine' }} engineSupported />);
    expect(codexModels).not.toHaveBeenCalled();
  });

  it('reads the list in Settings only when the model menu opens, and keeps it once read', async () => {
    const user = userEvent.setup();
    const { codexModels } = shell();
    render(<StartPicks {...props} settings="kind" pick={{ ...tab, model: 'gpt-6-luna' }} />);
    expect(codexModels).not.toHaveBeenCalled();
    const model = screen.getByRole('combobox', { name: 'Model' });
    await user.click(model);
    await waitFor(() => expect(rows()).toEqual(['Default model', 'GPT-6.2-Sol', 'GPT-6-Luna', 'Other model…']));
    await user.keyboard('{Escape}');
    await user.click(model);
    expect(rows()).toEqual(['Default model', 'GPT-6.2-Sol', 'GPT-6-Luna', 'Other model…']);
    expect(codexModels).toHaveBeenCalledOnce();
  });
});

describe('the Suggested tag', () => {
  const claudeMeta = { modelEfforts: {
    'claude-opus-5-5': { efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }, 'claude-sonnet-5-5': { efforts: ['low', 'high'] } } };
  const claudeModels = [{ id: 'claude-opus-5-5', name: 'Opus 5.5' }, { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5' }];
  const suggested: SuggestedPick = { harness: 'claude_code', model: 'claude-opus-5-5', effort: 'high', ultracode: false };
  const start: FactoryStartPick = { ...DEFAULT_START_PICK, model: 'claude-opus-5-5', effort: 'high' };
  function Held() {
    const [pick, setPick] = useState(start);
    return <StartPicks {...composerProps} pick={pick} onChange={setPick} suggested={suggested} models={claudeModels} modelMeta={claudeMeta} />;
  }
  const effortPill = () => screen.getByRole('button', { name: 'Effort' });

  it('sits in the effort pill between the level and the chevron, goes on another effort and comes back on the suggested one', async () => {
    const user = userEvent.setup();
    render(<Held />);
    expect(effortPill()).toHaveTextContent(/^HighSuggested$/);
    const tag = within(effortPill()).getByText('Suggested');
    expect(tag.previousElementSibling).toHaveTextContent('High');
    expect(tag.nextElementSibling?.tagName.toLowerCase()).toBe('svg');
    expect(effortPill()).toHaveAccessibleDescription('Selected: High · Suggested');
    await user.click(effortPill());
    await user.click(await screen.findByRole('menuitemradio', { name: 'Medium' }));
    expect(effortPill()).toHaveTextContent(/^Medium$/);
    await user.click(effortPill());
    await user.click(await screen.findByRole('menuitemradio', { name: 'High' }));
    expect(effortPill()).toHaveTextContent(/^HighSuggested$/);
  });

  /* Each tagged pill's description, the tag with the tooltip that names who
     suggested it, is one message per locale, in that locale's punctuation. */
  it.each([
    ['en', 'Model', 'Effort', 'beta’s coordinator suggests these picks.',
      'Suggested. beta’s coordinator suggests these picks.', 'Selected: High · Suggested. beta’s coordinator suggests these picks.'],
    ['ja', 'モデル', '推論の強度', 'beta のコーディネーターがこの設定を提案しています。',
      'おすすめ。beta のコーディネーターがこの設定を提案しています。', '選択中：高 · おすすめ。beta のコーディネーターがこの設定を提案しています。'],
  ] as const)('describes a tagged pill with its tooltip in one %s message', async (locale, modelName, effortName, tip, modelText, effortText) => {
    await changeLocale(locale);
    try {
      render(<StartPicks {...composerProps} pick={start} models={claudeModels} modelMeta={claudeMeta}
        coordinatorTags={{ model: true, effort: true, tip }} />);
      expect(screen.getByRole('combobox', { name: modelName })).toHaveAccessibleDescription(modelText);
      expect(screen.getByRole('button', { name: effortName })).toHaveAccessibleDescription(effortText);
    } finally {
      await changeLocale('en');
    }
  });

  it('goes when the model changes, even to one that takes the same effort', async () => {
    const user = userEvent.setup();
    render(<Held />);
    await user.click(screen.getByRole('combobox', { name: 'Model' }));
    await user.click(await screen.findByRole('option', { name: 'Sonnet' }));
    expect(effortPill()).toHaveTextContent(/^High$/);
  });

  it('draws its border from the accent token and its text in the Ultracode ink', () => {
    render(<StartPicks {...composerProps} pick={start} suggested={suggested} models={claudeModels} modelMeta={claudeMeta} />);
    const css = readFileSync(join(__dirname, 'start-box.css'), 'utf8');
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
    const computed = getComputedStyle(within(effortPill()).getByText('Suggested'));
    expect(computed.fontSize).toBe('10.5px');
    expect(computed.fontWeight).toBe('600');
    expect(computed.borderRadius).toBe('4px');
    expect(computed.padding).toBe('0px 5px');
    style.remove();
    /* jsdom drops a color-mix() value, so the colors are read from the one
       rule that styles the tag. Its text is the Ultracode ink, the boards'
       #67E8F9 in Normal Dark (nextAgentLook.test.tsx). */
    const rules = css.match(/[^}]*\.factory-start__suggested[^{]*\{[^}]*\}/g) ?? [];
    expect(rules).toHaveLength(1);
    expect(rules[0]).toContain('color: var(--factory-ultracode-ink);');
    expect(rules[0]).toContain('border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);');
  });

  it('holds a suggestion only on its harness, model, effort and Ultracode', () => {
    expect(holdsSuggestion(start, suggested)).toBe(true);
    expect(holdsSuggestion(start, undefined)).toBe(false);
    expect(holdsSuggestion({ ...start, effort: null }, { ...suggested, effort: null })).toBe(true);
    expect(holdsSuggestion({ ...start, effort: null }, { ...suggested, harness: null, effort: null })).toBe(false);
    expect(holdsSuggestion({ ...start, harness: 'codex_engine' }, suggested)).toBe(false);
    expect(holdsSuggestion({ ...start, model: null }, suggested)).toBe(false);
    expect(holdsSuggestion({ ...start, ultracode: true }, suggested)).toBe(false);
    expect(holdsSuggestion(start, { ...suggested, ultracode: null })).toBe(true);
    expect(holdsSuggestion({ ...start, harness: 'codex_tab', effort: 'ultra', model: null },
      { harness: 'codex_tab', model: null, effort: 'ultra', ultracode: false })).toBe(true);
    expect(holdsSuggestion(start, { ...suggested, harness: 'anton' })).toBe(false);
  });

  it.each(['none', 'minimal'])('marks a recommendation that keeps the engine’s %s effort', effort => {
    const pick = { harness: 'codex_engine', model: 'gpt-sol-6-1', effort, ultracode: false } as const;
    render(<StartPicks {...composerProps} engineSupported pick={pick} suggested={pick}
      modelMeta={{ modelEfforts: { 'gpt-sol-6-1': { efforts: ['none', 'minimal', 'low'] } } }} />);
    expect(effortPill()).toHaveTextContent('Suggested');
  });

  it('shows no tag without a suggestion', () => {
    render(<StartPicks {...composerProps} pick={start} models={claudeModels} modelMeta={claudeMeta} />);
    expect(effortPill()).toHaveTextContent(/^High$/);
  });
});

describe('offeredPick', () => {
  const hub = [{ id: 'opus-5-5', name: 'Claude Opus 5.5' }, { id: 'sonnet-5-5', name: 'Claude Sonnet 5.5' }];
  const catalog: StartCatalog = { models: hub, modelMeta: {
    modelProviders: { 'opus-5-5': 'anthropic', 'sonnet-5-5': 'anthropic' }, modelFamilies: { 'opus-5-5': 'opus', 'sonnet-5-5': 'sonnet' },
    modelEfforts: { 'opus-5-5': { efforts: ['low', 'medium'] }, 'sonnet-5-5': { efforts: ['low', 'medium', 'high'] } },
  } };
  const sol = { id: 'gpt-6.1-sol', name: 'GPT-6.1-Sol', efforts: ['low', 'medium'] } as const;

  it('keeps a recommended alias on a personal sign-in and resolves it on MindsHub when available', () => {
    const personal = { ...DEFAULT_START_PICK, model: 'sonnet', effort: 'high' };
    const mindshub = { ...personal, launch_mode: 'mindshub' } as const;
    expect(offeredPick(personal, catalog, null)).toEqual(personal);
    expect(offeredPick(personal, {}, null)).toEqual(personal);
    expect(offeredPick(mindshub, catalog, null)).toEqual({ ...mindshub, model: 'claude-sonnet-5-5' });
    expect(offeredPick(mindshub, {}, null)).toEqual(mindshub);
  });

  it('keeps a model Claude’s menu lists, at the effort it takes', () => {
    const sonnet = { ...DEFAULT_START_PICK, model: 'claude-sonnet-5-5', effort: 'high' };
    expect(offeredPick(sonnet, catalog, null)).toBe(sonnet);
    expect(offeredPick({ ...DEFAULT_START_PICK, model: 'claude-opus-5-5', effort: 'high' }, catalog, null))
      .toEqual({ ...DEFAULT_START_PICK, model: 'claude-opus-5-5' });
  });

  it('falls to the harness’s own default for a model the path’s menu doesn’t list', () => {
    expect(offeredPick({ ...DEFAULT_START_PICK, launch_mode: 'mindshub', model: 'claude-opus-5-4', effort: 'high' }, catalog, null))
      .toEqual({ ...DEFAULT_START_PICK, launch_mode: 'mindshub' });
    const tab = { ...DEFAULT_START_PICK, harness: 'codex_tab', model: 'gpt-6.1-sol', effort: 'medium' } as const;
    expect(offeredPick(tab, catalog, [sol])).toBe(tab);
    /* Before Codex's list is read, and once it has moved on. */
    for (const listed of [null, [{ ...sol, id: 'gpt-6.2-sol' }]]) {
      expect(offeredPick(tab, catalog, listed)).toEqual({ ...DEFAULT_START_PICK, harness: 'codex_tab' });
    }
  });

  it.each(['codex_engine', 'anton'] as const)('leaves a %s pick as the sidecar recommended it from MindsHub’s catalog', harness => {
    /* Anton's menu lists `sonnet-5-5`, without the maker. */
    const pick = { ...DEFAULT_START_PICK, harness, model: harness === 'anton' ? 'claude-sonnet-5-5' : 'gpt-sol-6-1', effort: 'medium' };
    expect(offeredPick(pick, catalog, null)).toBe(pick);
  });
});
