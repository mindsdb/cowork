/*
 * What a change of harness does to the model and the effort, for every pair
 * of harnesses and each kind of model, against what the base did. Each
 * harness spells one model its own way. The base's answers are in
 * fixtures/harness-switch-<sha>.json, written by running this file there with
 * HARNESS_SWITCH_OUT=<file>.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FactoryStartPick } from '../../../../shared/factory-contract';
import { codingApi } from '../../code/api';
import { startPath, type StartPath } from '../harness/harnessOptions';
import { DEFAULT_START_PICK, StartPicks } from './StartPicks';

vi.mock('../../code/api', () => ({ codingApi: { models: vi.fn() } }));
const codexModels = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/host', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../platform/host')>();
  const absent = async () => ({ claude: { kind: 'not_installed' as const }, codex: { kind: 'not_installed' as const } });
  return { ...actual, host: { ...actual.host, factoryHealth: { cliVersions: absent, codexModels } } };
});

const LABELS: Record<StartPath, string> = {
  claudeOwn: 'Claude · your sign-in', claudeMindsHub: 'Claude · MindsHub', codexMindsHub: 'Codex · MindsHub',
  codexOwn: 'Codex · your sign-in', anton: 'Anton',
};
const PATHS = Object.keys(LABELS) as StartPath[];
/* The ids each harness can keep on a switch. GPT-6.1 Sol runs on three of them. */
const OFFERED: Record<StartPath, readonly string[]> = {
  claudeOwn: ['claude-opus-5-5', 'claude-haiku-5-5'], claudeMindsHub: ['claude-opus-5-5', 'claude-haiku-5-5'],
  codexMindsHub: ['opus', 'opus-5-5', 'haiku-5-5', 'gpt-sol-6-1'], codexOwn: ['gpt-6.1-sol', 'gpt-6-luna'],
  anton: ['opus', 'opus-5-5', 'haiku-5-5', 'gpt-sol-6-1'],
};
/* One model's id on each harness that runs it. Haiku takes no High. */
const MODELS: Record<string, Partial<Record<StartPath, string>>> = {
  'Opus 5.5': { claudeOwn: 'claude-opus-5-5', claudeMindsHub: 'claude-opus-5-5', codexMindsHub: 'opus-5-5', anton: 'opus-5-5' },
  'Haiku 5.5': { claudeOwn: 'claude-haiku-5-5', claudeMindsHub: 'claude-haiku-5-5', codexMindsHub: 'haiku-5-5', anton: 'haiku-5-5' },
  'GPT-6.1 Sol': { codexMindsHub: 'gpt-sol-6-1', codexOwn: 'gpt-6.1-sol', anton: 'gpt-sol-6-1' },
  /* Codex's own list alone holds it. */
  'GPT-6 Luna': { codexOwn: 'gpt-6-luna' },
  /* A name that moves with each release: Claude Code's isn't MindsHub's. */
  'Opus alias': { claudeOwn: 'opus', claudeMindsHub: 'opus', codexMindsHub: 'opus', anton: 'opus' },
};
const hub = [{ id: 'opus', name: 'Claude Opus' }, { id: 'opus-5-5', name: 'Claude Opus 5.5' }, { id: 'haiku-5-5', name: 'Claude Haiku 5.5' },
  { id: 'gpt-sol-6-1', name: 'GPT-6.1 Sol' }];
const all = { efforts: ['low', 'medium', 'high', 'xhigh'] };
const meta = {
  modelProviders: { opus: 'anthropic', 'opus-5-5': 'anthropic', 'haiku-5-5': 'anthropic', 'gpt-sol-6-1': 'openai' },
  modelFamilies: { opus: 'opus', 'opus-5-5': 'opus', 'haiku-5-5': 'haiku', 'gpt-sol-6-1': 'gpt-sol' },
  modelEfforts: { opus: all, 'opus-5-5': all, 'haiku-5-5': { efforts: ['low'] }, 'gpt-sol-6-1': all },
  engineCatalog: { defaultModel: 'gpt-sol-6-1', models: hub, source: 'live' as const },
};

const pickOn = (path: StartPath, model: string | null, effort: FactoryStartPick['effort']): FactoryStartPick => ({
  ...DEFAULT_START_PICK, model, effort,
  ...(path === 'claudeMindsHub' && { launch_mode: 'mindshub' as const }),
  ...(path === 'codexMindsHub' && { harness: 'codex_engine' as const }), ...(path === 'codexOwn' && { harness: 'codex_tab' as const }),
  ...(path === 'anton' && { harness: 'anton' as const }),
});

async function switched(pick: FactoryStartPick, to: StartPath): Promise<FactoryStartPick> {
  const onChange = vi.fn<(next: FactoryStartPick) => void>();
  const user = userEvent.setup();
  render(<StartPicks agent="Build" pick={pick} onChange={onChange} supported engineSupported disabled={false} flexibleUltracode={false}
    models={hub} modelMeta={meta} />);
  await user.click(screen.getByRole('button', { name: /^Agents / }));
  await user.click(await screen.findByRole('menuitemradio', { name: LABELS[to] }));
  await waitFor(() => expect(onChange).toHaveBeenCalledOnce());
  cleanup();
  return onChange.mock.calls[0][0];
}

interface Cell { from: StartPath; to: StartPath; model: string; id: string | null; effort: string | null }
const cells: Cell[] = [];
const CASES = PATHS.flatMap(from => [...Object.keys(MODELS).filter(model => MODELS[model][from]), 'None'].flatMap(model =>
  PATHS.filter(to => to !== from).map(to => ({ from, to, model }))));

beforeEach(() => {
  codexModels.mockClear();
  vi.mocked(codingApi.models).mockResolvedValue({ items: hub.map(({ id }) => id) });
  codexModels.mockResolvedValue({ kind: 'models', models: [
    { id: 'gpt-6.1-sol', name: 'GPT-6.1-Sol', efforts: ['low', 'high'] }, { id: 'gpt-6-luna', name: 'GPT-6-Luna', efforts: ['low', 'high'] }] });
});

const out = process.env.HARNESS_SWITCH_OUT;
afterAll(() => { if (out) writeFileSync(out, JSON.stringify(cells, null, 1) + '\n'); });

describe('a change of harness', () => {
  it.each(CASES)('$from to $to on $model', async ({ from, to, model }) => {
    const id = model === 'None' ? null : MODELS[model][from]!;
    const effort = model === 'None' ? null : model === 'Haiku 5.5' ? 'low' : 'high';
    const next = await switched(pickOn(from, id, effort), to);
    expect(startPath(next.harness, next.launch_mode)).toBe(to);
    cells.push({ from, to, model, id: next.model, effort: next.effort });
    if (out) return;
    const sameHarness = from.startsWith('claude') && to.startsWith('claude');
    const moving = model === 'Opus alias' && (from.startsWith('claude') !== to.startsWith('claude'));
    const resolves = from === 'claudeOwn' && to === 'claudeMindsHub' && model === 'Opus alias';
    const kept = resolves ? 'claude-opus-5-5' : sameHarness ? id : moving ? null : MODELS[model]?.[to] ?? null;
    expect(next).toMatchObject({ model: kept, effort: kept && effort, ultracode: false });
    /* No switch leaves a model the new harness's menu doesn't list. */
    if (next.model && !sameHarness) expect(OFFERED[to]).toContain(next.model);
  });

  it.skipIf(Boolean(out))('keeps existing pins, resolves a personal alias on MindsHub and adds only models the new harness offers', () => {
    const base = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/harness-switch-16d0ee51.json'), 'utf8')) as Cell[];
    expect(base).toHaveLength(cells.length);
    const changed = cells.filter((cell, index) => JSON.stringify(cell) !== JSON.stringify(base[index]));
    expect(base.filter((cell, index) => cell.id !== null && cells[index].id !== cell.id)).toEqual([
      { from: 'claudeOwn', to: 'claudeMindsHub', model: 'Opus alias', id: 'opus', effort: 'high' },
    ]);
    expect(changed.every(cell => OFFERED[cell.to].includes(cell.id!))).toBe(true);
    expect(changed).toHaveLength(29);
  });
});

it('drops the effort and keeps the model when the model takes another set of efforts there', async () => {
  const next = await switched(pickOn('claudeOwn', 'claude-haiku-5-5', 'high'), 'codexMindsHub');
  expect(next).toMatchObject({ harness: 'codex_engine', model: 'haiku-5-5', effort: null });
});

it('drops Ultracode on a switch from Claude Code, and keeps the model and the effort', async () => {
  const next = await switched({ ...pickOn('claudeOwn', 'claude-opus-5-5', 'xhigh'), ultracode: true }, 'codexMindsHub');
  expect(next).toMatchObject({ model: 'opus-5-5', effort: 'xhigh', ultracode: false });
});

describe("a change to the user's own Codex, whose models a read lists", () => {
  const sol = pickOn('codexMindsHub', 'gpt-sol-6-1', 'high');
  const picks = (pick: FactoryStartPick, onChange: (next: FactoryStartPick) => void) => <StartPicks agent="Build" pick={pick} onChange={onChange}
    supported engineSupported disabled={false} flexibleUltracode={false} models={hub} modelMeta={meta} />;

  async function choose(name: string) {
    await userEvent.click(screen.getByRole('button', { name: /^Agents / }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name }));
  }

  it("takes Codex's defaults when the read fails", async () => {
    codexModels.mockResolvedValue({ kind: 'failed' });
    expect(await switched(sol, 'codexOwn')).toMatchObject({ harness: 'codex_tab', model: null, effort: null });
  });

  it('drops the waiting change once the user picks another harness', async () => {
    let answer!: (read: unknown) => void;
    codexModels.mockReturnValue(new Promise(resolve => { answer = resolve; }));
    const onChange = vi.fn<(next: FactoryStartPick) => void>();
    render(picks(sol, onChange));
    await choose(LABELS.codexOwn);
    expect(onChange).not.toHaveBeenCalled();
    await choose(LABELS.anton);
    await act(async () => { answer({ kind: 'models', models: [{ id: 'gpt-6.1-sol', name: 'GPT-6.1-Sol', efforts: ['high'] }] }); });
    expect(onChange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ harness: 'anton', model: 'gpt-sol-6-1' }));
  });

  it('drops the waiting change once the pick changes', async () => {
    let answer!: (read: unknown) => void;
    codexModels.mockReturnValue(new Promise(resolve => { answer = resolve; }));
    const onChange = vi.fn<(next: FactoryStartPick) => void>();
    const view = render(picks(sol, onChange));
    await choose(LABELS.codexOwn);
    view.rerender(picks({ ...sol, effort: 'low' }, onChange));
    await act(async () => { answer({ kind: 'models', models: [] }); });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('tells its surface while the change waits, and gives the pick to the surface as it is by then', async () => {
    let answer!: (read: unknown) => void;
    codexModels.mockReturnValue(new Promise(resolve => { answer = resolve; }));
    const onSwitching = vi.fn<(waiting: boolean) => void>();
    const before = vi.fn<(next: FactoryStartPick) => void>();
    const after = vi.fn<(next: FactoryStartPick) => void>();
    const shown = (onChange: typeof before) => <StartPicks agent="Build" pick={sol} onChange={onChange} onSwitching={onSwitching}
      supported engineSupported disabled={false} flexibleUltracode={false} models={hub} modelMeta={meta} />;
    const view = render(shown(before));
    await choose(LABELS.codexOwn);
    expect(onSwitching.mock.calls).toEqual([[true]]);
    view.rerender(shown(after));
    await act(async () => { answer({ kind: 'models', models: [{ id: 'gpt-6.1-sol', name: 'GPT-6.1-Sol', efforts: ['high'] }] }); });
    expect(onSwitching.mock.calls).toEqual([[true], [false]]);
    expect(before).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ harness: 'codex_tab', model: 'gpt-6.1-sol', effort: 'high' }));
  });

  it('reads nothing on a pick with no model', async () => {
    await switched(pickOn('codexMindsHub', null, null), 'anton');
    expect(codexModels).not.toHaveBeenCalled();
  });
});

it('leaves out a model the new harness lists but the plan locks', async () => {
  const onChange = vi.fn<(next: FactoryStartPick) => void>();
  render(<StartPicks agent="Build" pick={pickOn('claudeOwn', 'claude-opus-5-5', 'high')} onChange={onChange} supported engineSupported
    disabled={false} flexibleUltracode={false} models={hub} modelMeta={{ ...meta, modelEnabled: { 'opus-5-5': false } }} />);
  await userEvent.click(screen.getByRole('button', { name: /^Agents / }));
  await userEvent.click(await screen.findByRole('menuitemradio', { name: LABELS.codexMindsHub }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ harness: 'codex_engine', model: null, effort: null, ultracode: false });
});
