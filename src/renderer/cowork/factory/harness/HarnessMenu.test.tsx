import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { FactoryCliVersions } from '../../../../shared/factory-cli';
import { HarnessMenu } from './HarnessMenu';
import type { HarnessAvailability, HarnessPath } from './harnessOptions';

const cliVersions = vi.hoisted(() => vi.fn<() => Promise<FactoryCliVersions>>());
vi.mock('../../../platform/host', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../platform/host')>();
  return { ...actual, host: { ...actual.host, factoryHealth: { cliVersions } } };
});

const entries = [
  ['claudeOwn', 'Claude · your sign-in', 'your Claude plan', 'Runs your own Claude Code in a terminal, on your own sign-in.'],
  ['claudeMindsHub', 'Claude · MindsHub', 'your MindsHub credits', 'Runs your own Claude Code in a terminal, through MindsHub.'],
  ['codexMindsHub', 'Codex · MindsHub', 'your MindsHub credits', "Built on OpenAI's open-source Codex. Uses MindsHub models and your MindsHub credits. Nothing to install."],
  ['codexOwn', 'Codex · your sign-in', 'your ChatGPT plan or key', 'Runs your own Codex CLI in a terminal, on your ChatGPT plan or OpenAI key.'],
  ['anton', 'Anton', 'your MindsHub credits, or your provider key', 'Runs on MindsHub, or on a provider key you set in Settings.'],
] as const;
const allPaths: HarnessAvailability = {
  paths: entries.map(([path]) => path), terminalTabs: true,
};
const installed: FactoryCliVersions = {
  claude: { kind: 'version', version: '2.1.322' }, codex: { kind: 'version', version: '0.173.0' },
};
const missing: FactoryCliVersions = { claude: { kind: 'not_installed' }, codex: { kind: 'not_installed' } };
const claudeTooltip = "Claude Code isn't installed on this computer";
const codexTooltip = "The Codex CLI isn't installed on this computer";
const helps = new Map<HarnessPath, string>(entries.map(([path, , , help]) => [path, help]));
/* A row's tooltip: its help, then the missing CLI where one is missing. */
function rowTitle(path: HarnessPath, missingCli?: string) {
  const help = helps.get(path) ?? '';
  return missingCli ? help + '\n' + missingCli : help;
}

beforeEach(() => {
  cliVersions.mockReset().mockResolvedValue(installed);
});

function renderMenu(availability: HarnessAvailability = allPaths, value: HarnessPath | null = 'claudeOwn') {
  const onChange = vi.fn<(path: HarnessPath) => void>();
  render(<div className="composer-frame"><HarnessMenu availability={availability} agent="Build"
    value={value} onChange={onChange} /></div>);
  return onChange;
}

async function openMenu() {
  await userEvent.click(screen.getByRole('button', { name: /^Agents\b/ }));
  return screen.findByRole('menu', { name: 'Who runs Build' });
}

it('orders every shipped path and gives each its payer, its help as a tooltip, and own launch choice', async () => {
  const onChange = renderMenu();
  const menu = await openMenu();
  const rows = within(menu).getAllByRole('menuitemradio');
  expect(rows).toHaveLength(entries.length);
  for (const [index, [path, label, payer, help]] of entries.entries()) {
    expect(within(rows[index]).getByText(label, { exact: true })).toBeVisible();
    expect(within(rows[index]).getByText(payer, { exact: true })).toBeVisible();
    expect(within(rows[index]).getByText(help, { exact: true })).toHaveClass('sr-only');
    expect(rows[index]).toHaveAttribute('title', help);
    expect(rows[index]).toHaveAccessibleDescription(payer + ' ' + help);
    expect(rows[index]).toHaveAttribute('aria-checked', String(path === 'claudeOwn'));
  }
  for (const [index, [path, label]] of entries.entries()) {
    const popup = index === 0 ? menu : await openMenu();
    await userEvent.click(within(popup).getByText(label, { exact: true }));
    expect(onChange.mock.lastCall?.[0]).toBe(path);
  }
});

it.each([
  { name: 'engine and personal Claude shipped', availability: { ...allPaths, paths: ['claudeOwn', 'codexMindsHub'] },
    labels: ['Claude', 'Codex'] },
  { name: 'terminal tabs unsupported', availability: { ...allPaths, terminalTabs: false },
    labels: ['Codex', 'Anton'] },
] satisfies { name: string; availability: HarnessAvailability; labels: string[] }[])(
  'uses the plain name for each remaining single path with $name', async ({ availability, labels }) => {
    renderMenu(availability);
    const rows = within(await openMenu()).getAllByRole('menuitemradio');
    expect(rows).toHaveLength(labels.length);
    for (const [index, label] of labels.entries()) {
      expect(within(rows[index]).getByText(label, { exact: true })).toBeVisible();
      if (label === 'Claude') {
        expect(within(rows[index]).getByText('your Claude plan')).toBeVisible();
        expect(rows[index]).toHaveAttribute('title', 'Runs your own Claude Code in a terminal, on your own sign-in.');
      }
    }
  },
);

it.each([
  { installedCli: 'Claude', versions: { claude: installed.claude, codex: missing.codex },
    titles: [rowTitle('claudeOwn'), rowTitle('claudeMindsHub'), rowTitle('codexMindsHub'), rowTitle('codexOwn', codexTooltip), rowTitle('anton')],
    label: 'Claude · your sign-in', path: 'claudeOwn' },
  { installedCli: 'Codex', versions: { claude: missing.claude, codex: installed.codex },
    titles: [rowTitle('claudeOwn', claudeTooltip), rowTitle('claudeMindsHub', claudeTooltip), rowTitle('codexMindsHub'), rowTitle('codexOwn'), rowTitle('anton')],
    label: 'Codex · your sign-in', path: 'codexOwn' },
])('marks only the absent CLI and allows selection when only $installedCli is installed', async ({ versions, titles, label, path }) => {
  cliVersions.mockResolvedValueOnce(versions);
  const onChange = renderMenu(allPaths, null);
  const menu = await openMenu();
  const rows = within(menu).getAllByRole('menuitemradio');
  await waitFor(() => expect(rows.map(row => row.getAttribute('title'))).toEqual(titles));
  for (const row of rows) expect(row).not.toHaveAttribute('aria-disabled', 'true');
  await userEvent.click(within(menu).getByRole('menuitemradio', { name: label }));
  expect(onChange.mock.lastCall?.[0]).toBe(path);
});

it('probes again on open, keeps missing CLIs pickable, and never marks the engine or Anton missing', async () => {
  cliVersions.mockResolvedValueOnce(missing);
  const onChange = renderMenu();
  expect(cliVersions).not.toHaveBeenCalled();
  let menu = await openMenu();
  await waitFor(() => expect(within(menu).getAllByTitle(claudeTooltip, { exact: false })).toHaveLength(2));
  const [personalClaude, managedClaude, engine, codex, anton] = within(menu).getAllByRole('menuitemradio');
  expect(personalClaude).toHaveAttribute('title', rowTitle('claudeOwn', claudeTooltip));
  expect(managedClaude).toHaveAttribute('title', rowTitle('claudeMindsHub', claudeTooltip));
  expect(codex).toHaveAttribute('title', rowTitle('codexOwn', codexTooltip));
  expect(engine).toHaveAttribute('title', rowTitle('codexMindsHub'));
  expect(anton).toHaveAttribute('title', rowTitle('anton'));
  await userEvent.click(codex);
  expect(onChange.mock.lastCall?.[0]).toBe('codexOwn');

  menu = await openMenu();
  expect(cliVersions).toHaveBeenCalledTimes(2);
  await waitFor(() => {
    expect(within(menu).queryByTitle(claudeTooltip, { exact: false })).toBeNull();
    expect(within(menu).queryByTitle(codexTooltip, { exact: false })).toBeNull();
  });
});

it('ignores a stale missing result after the menu reopens and the current probe fails', async () => {
  let finishOldRead!: (versions: FactoryCliVersions) => void;
  cliVersions.mockReturnValueOnce(new Promise(resolve => { finishOldRead = resolve; }))
    .mockResolvedValueOnce({ claude: { kind: 'failed' }, codex: { kind: 'failed' } });
  const onChange = renderMenu(allPaths, null);
  await openMenu();
  await userEvent.keyboard('{Escape}');
  const menu = await openMenu();
  expect(cliVersions).toHaveBeenCalledTimes(2);
  await act(async () => finishOldRead(missing));
  expect(within(menu).queryByTitle(claudeTooltip, { exact: false })).toBeNull();
  expect(within(menu).queryByTitle(codexTooltip, { exact: false })).toBeNull();
  await userEvent.click(within(menu).getByRole('menuitemradio', { name: 'Codex · your sign-in' }));
  expect(onChange.mock.lastCall?.[0]).toBe('codexOwn');
});

it.each([
  { name: 'only personal Claude', availability: { ...allPaths, paths: ['claudeOwn'] }, value: 'claudeOwn', label: 'Claude · your sign-in', row: 'Claude' },
  { name: 'both Claude paths', availability: allPaths, value: 'claudeOwn', label: 'Claude · your sign-in', row: 'Claude · your sign-in' },
  { name: 'Codex · MindsHub picked beside personal Claude', availability: { ...allPaths, paths: ['claudeOwn', 'codexMindsHub'] }, value: 'codexMindsHub', label: 'Codex · MindsHub', row: 'Codex' },
] satisfies { name: string; availability: HarnessAvailability; value: HarnessPath; label: string; row: string }[])(
  'names whose sign-in runs the pick on the closed trigger with $name, and leaves the row as it was', async ({ availability, value, label, row }) => {
    renderMenu(availability, value);
    const trigger = screen.getByRole('button', { name: 'Agents ' + label });
    expect(within(trigger).getByText('Agents')).toHaveClass('sr-only');
    expect(within(trigger).getByText(label, { exact: true })).toBeVisible();
    await userEvent.click(trigger);
    const menu = await screen.findByRole('menu', { name: 'Who runs Build' });
    expect(within(menu).getByRole('menuitemradio', { name: row })).toHaveAttribute('aria-checked', 'true');
  },
);

it('shows "Agents" while nothing is picked', () => {
  renderMenu(allPaths, null);
  const trigger = screen.getByRole('button', { name: 'Agents' });
  expect(within(trigger).getByText('Agents')).not.toHaveClass('sr-only');
});

it('keeps the chat composer\'s visible "Agents" word and plain harness name', () => {
  render(<div className="composer-frame"><HarnessMenu availability={{ paths: ['claudeOwn', 'anton'], terminalTabs: true }}
    agent="this chat" value="claudeOwn" onChange={vi.fn()} agentsLabel="visible" /></div>);
  const trigger = screen.getByRole('button', { name: 'Agents Claude' });
  expect(within(trigger).getByText('Agents')).not.toHaveClass('sr-only');
});

it('maps each Start path to its harness and back, and reads no harness as Claude Code', async () => {
  const { pathHarness, startPath } = await import('./harnessOptions');
  const { START_HARNESSES } = await import('../../../../shared/factory-contract');
  expect((['claudeOwn', 'codexMindsHub', 'codexOwn'] as const).map(pathHarness)).toEqual(['claude_code', 'codex_engine', 'codex_tab']);
  for (const harness of START_HARNESSES) expect(pathHarness(startPath(harness))).toBe(harness);
  expect(startPath()).toBe('claudeOwn');
  expect(startPath('claude_code', 'mindshub')).toBe('claudeMindsHub');
  expect(pathHarness('claudeMindsHub')).toBe('claude_code');
});
