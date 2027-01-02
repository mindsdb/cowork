import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { FactoryCliVersions, HarnessSignInState, PersonalHarness } from '../../../../shared/factory-cli';
import en from '../../../../shared/i18n/locales/en/factory.json';
import { ChatHarnessMenu } from './ChatHarnessMenu';
import { HarnessMenu, HarnessPanel } from './HarnessMenu';
import type { HarnessAvailability, HarnessPath } from './harnessOptions';

const personalSignInStatus = vi.hoisted(() => vi.fn<(path: PersonalHarness) => Promise<HarnessSignInState>>());
const openPersonalSignIn = vi.hoisted(() => vi.fn<(path: PersonalHarness) => Promise<boolean>>());
const account = vi.hoisted(() => ({
  mindsHub: 'signed_in' as HarnessSignInState, anton: 'signed_in' as HarnessSignInState,
  signIn: vi.fn<() => Promise<void>>(),
}));
const shell = vi.hoisted(() => ({ supportsSignIn: true, showTab: null as ((id: string) => void) | null }));
vi.mock('../account/HarnessAccountSignIn', () => ({ useHarnessAccountSignIn: () => account }));

const cliVersions = vi.hoisted(() => vi.fn<() => Promise<FactoryCliVersions>>());
vi.mock('../../../platform/host', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../platform/host')>();
  return { ...actual, host: { ...actual.host, factoryHealth: {
    cliVersions, get personalSignInStatus() { return shell.supportsSignIn ? personalSignInStatus : undefined; }, openPersonalSignIn,
  }, userTerminal: { onShowTab: (callback: (id: string) => void) => {
    shell.showTab = callback;
    return () => { shell.showTab = null; };
  } } } };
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
const rowEntries = new Map<HarnessPath, (typeof entries)[number]>(entries.map(entry => [entry[0], entry]));
/* A Factory row's accessible description: its payer, then its tooltip's
   copy, which puts the missing CLI where one is missing on a line of its
   own after the help. */
function rowDescription(path: HarnessPath, missingCli?: string) {
  const [, , payer, help] = rowEntries.get(path)!;
  return payer + ' ' + (missingCli ? help + '\n' + missingCli : help) + ' Signed in';
}
/* A row's tooltip, found by its text outside the row's hidden copy. */
async function tooltip(text: string) {
  return (await screen.findByText(text, { exact: false, ignore: '[hidden], [hidden] *' })).closest('[data-side]');
}

beforeEach(() => {
  cliVersions.mockReset().mockResolvedValue(installed);
  personalSignInStatus.mockReset().mockResolvedValue('signed_in');
  openPersonalSignIn.mockReset().mockResolvedValue(true);
  account.mindsHub = 'signed_in';
  account.anton = 'signed_in';
  account.signIn.mockReset().mockResolvedValue(undefined);
  shell.supportsSignIn = true;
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

it('keeps its own box and trigger over the shared menu, and opts out of the window drag region', async () => {
  renderMenu();
  const trigger = screen.getByRole('button', { name: /^Agents\b/ });
  expect(trigger).toHaveClass('meta-pill harness-menu-trigger', { exact: true });
  const menu = await openMenu();
  expect(menu).toHaveClass('p-[6px]', 'border', 'border-solid', 'border-line-2', 'rounded-[12px]', 'bg-[var(--surface-raised)]',
    'shadow-sh-popup', '!animate-none', '[-webkit-app-region:no-drag]');
  /* cn drops the shared popup's own fill, corners and padding, so neither stylesheet order brings them back. */
  for (const shared of ['bg-surface', 'rounded-[10px]', 'py-1']) expect(menu).not.toHaveClass(shared);
  expect(trigger).toHaveAttribute('data-popup-open');
  expect(trigger).toHaveClass('meta-pill harness-menu-trigger', { exact: true });
});

it("takes the shared menu's open fill in a composer's toolbar", async () => {
  render(<div className="composer-frame"><HarnessMenu inComposer availability={allPaths} agent="Build" value="claudeOwn" onChange={vi.fn()} /></div>);
  await openMenu();
  expect(document.querySelector('.harness-menu-trigger')).toHaveClass('data-[popup-open]:!bg-surface-2', 'data-[popup-open]:!text-ink');
});

it('reports each open and close, returns focus to the trigger, and closes as focus moves into an iframe', async () => {
  const onOpenChange = vi.fn();
  render(<><div className="composer-frame"><HarnessMenu availability={allPaths} agent="Build" value="claudeOwn"
    onChange={vi.fn()} onOpenChange={onOpenChange} /></div><iframe title="Preview" /></>);
  await openMenu();
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.getByRole('button', { name: /^Agents\b/ })).toHaveFocus());
  expect(onOpenChange.mock.calls.map(([open]) => open)).toEqual([true, false]);

  await openMenu();
  const active = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(screen.getByTitle('Preview'));
  window.dispatchEvent(new Event('blur'));
  await act(() => new Promise(resolve => setTimeout(resolve, 0)));
  active.mockRestore();
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  expect(onOpenChange.mock.calls.map(([open]) => open)).toEqual([true, false, true, false]);
});

it('opens nothing while it is disabled or has no harness to offer', async () => {
  const { rerender } = render(<HarnessMenu availability={allPaths} agent="Build" value="claudeOwn" onChange={vi.fn()} disabled />);
  const trigger = screen.getByRole('button', { name: /^Agents\b/ });
  expect(trigger).toBeDisabled();
  await userEvent.click(trigger);
  expect(screen.queryByRole('menu')).toBeNull();
  rerender(<HarnessMenu availability={{ paths: [], terminalTabs: true }} agent="Build" value={null} onChange={vi.fn()} />);
  expect(screen.getByRole('button', { name: 'Agents' })).toBeDisabled();
});

/* Only .meta-pill's own look, 28px with no border, reaches a composer's
   toolbar. The exclusion adds no weight, so .meta-pill's hover still wins. */
it("draws its bordered pill everywhere but in a composer's toolbar", () => {
  const css = readFileSync(join(__dirname, 'harness-menu.css'), 'utf8');
  expect(css).toMatch(/button\.meta-pill\.harness-menu-trigger:not\(:where\(\.composer-toolbar \*\)\) \{\s+border: 1px solid var\(--line-2\);/);
  /* Its accent border and fill while open stay out of a toolbar too. */
  expect(css.match(/\.harness-menu-trigger[^{]*\[data-popup-open\][^{]*\{/g)).toEqual(['.harness-menu-trigger[data-popup-open]:not(:where(.composer-toolbar *)) {']);
});

it('orders every shipped path and gives each its payer, its help as a tooltip, and own launch choice', async () => {
  const onChange = renderMenu();
  const menu = await openMenu();
  const rows = within(menu).getAllByRole('menuitemradio');
  expect(rows).toHaveLength(entries.length);
  for (const [index, [path, label, payer, help]] of entries.entries()) {
    expect(within(rows[index]).getByText(label, { exact: true })).toBeVisible();
    expect(within(rows[index]).getByText(payer, { exact: true })).toBeVisible();
    expect(within(rows[index]).getByText(help, { exact: true })).not.toBeVisible();
    expect(rows[index]).not.toHaveAttribute('title');
    expect(rows[index]).toHaveAccessibleDescription(rowDescription(path));
    expect(rows[index]).toHaveAttribute('aria-checked', String(path === 'claudeOwn'));
  }
  for (const [index, [path, label]] of entries.entries()) {
    const popup = index === 0 ? menu : await openMenu();
    await userEvent.click(within(popup).getByText(label, { exact: true }));
    expect(onChange.mock.lastCall?.[0]).toBe(path);
  }
  const popup = await openMenu();
  await userEvent.hover(within(popup).getByRole('menuitemradio', { name: 'Codex · MindsHub' }));
  expect(await tooltip("Built on OpenAI's open-source Codex.")).not.toBeNull();
});

it.each([
  { name: 'engine and personal Claude shipped', availability: { ...allPaths, paths: ['claudeOwn', 'codexMindsHub'] },
    labels: ['Claude', 'Codex'] },
  { name: 'terminal tabs unsupported', availability: { ...allPaths, terminalTabs: false },
    labels: ['Codex · MindsHub', 'Anton'] },
] satisfies { name: string; availability: HarnessAvailability; labels: string[] }[])(
  'names a row by its family alone where the build has one path in it, with $name', async ({ availability, labels }) => {
    renderMenu(availability);
    const rows = within(await openMenu()).getAllByRole('menuitemradio');
    expect(rows).toHaveLength(labels.length);
    for (const [index, label] of labels.entries()) {
      expect(within(rows[index]).getByText(label, { exact: true })).toBeVisible();
      if (label === 'Claude') {
        expect(within(rows[index]).getByText('your Claude plan')).toBeVisible();
        expect(rows[index]).toHaveAccessibleDescription(rowDescription('claudeOwn'));
      }
    }
  },
);

it.each([
  { installedCli: 'Claude', versions: { claude: installed.claude, codex: missing.codex },
    descriptions: [rowDescription('claudeOwn'), rowDescription('claudeMindsHub'), rowDescription('codexMindsHub'), rowDescription('codexOwn', codexTooltip), rowDescription('anton')],
    label: 'Claude · your sign-in', path: 'claudeOwn' },
  { installedCli: 'Codex', versions: { claude: missing.claude, codex: installed.codex },
    descriptions: [rowDescription('claudeOwn', claudeTooltip), rowDescription('claudeMindsHub', claudeTooltip), rowDescription('codexMindsHub'), rowDescription('codexOwn'), rowDescription('anton')],
    label: 'Codex · your sign-in', path: 'codexOwn' },
])('marks only the absent CLI and allows selection when only $installedCli is installed', async ({ versions, descriptions, label, path }) => {
  cliVersions.mockResolvedValueOnce(versions);
  const onChange = renderMenu(allPaths, null);
  const menu = await openMenu();
  const rows = within(menu).getAllByRole('menuitemradio');
  await waitFor(() => rows.forEach((row, index) => expect(row).toHaveAccessibleDescription(descriptions[index])));
  for (const row of rows) expect(row).not.toHaveAttribute('aria-disabled', 'true');
  await userEvent.click(within(menu).getByRole('menuitemradio', { name: label }));
  expect(onChange.mock.lastCall?.[0]).toBe(path);
});

it('probes again on open, keeps missing CLIs pickable, and never marks the engine or Anton missing', async () => {
  cliVersions.mockResolvedValueOnce(missing);
  const onChange = renderMenu();
  expect(cliVersions).not.toHaveBeenCalled();
  let menu = await openMenu();
  await waitFor(() => expect(within(menu).getAllByText(claudeTooltip, { exact: false })).toHaveLength(2));
  const [personalClaude, managedClaude, engine, codex, anton] = within(menu).getAllByRole('menuitemradio');
  expect(personalClaude).toHaveAccessibleDescription(rowDescription('claudeOwn', claudeTooltip));
  expect(managedClaude).toHaveAccessibleDescription(rowDescription('claudeMindsHub', claudeTooltip));
  expect(codex).toHaveAccessibleDescription(rowDescription('codexOwn', codexTooltip));
  expect(engine).toHaveAccessibleDescription(rowDescription('codexMindsHub'));
  expect(anton).toHaveAccessibleDescription(rowDescription('anton'));
  await userEvent.hover(codex);
  expect(await tooltip(codexTooltip)).not.toBeNull();
  await userEvent.click(codex);
  expect(onChange.mock.lastCall?.[0]).toBe('codexOwn');

  menu = await openMenu();
  expect(cliVersions).toHaveBeenCalledTimes(2);
  await waitFor(() => {
    expect(within(menu).queryByText(claudeTooltip, { exact: false })).toBeNull();
    expect(within(menu).queryByText(codexTooltip, { exact: false })).toBeNull();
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
  expect(within(menu).queryByText(claudeTooltip, { exact: false })).toBeNull();
  expect(within(menu).queryByText(codexTooltip, { exact: false })).toBeNull();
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

/* Cowork chat's rows keep their help as a line under the row, and name a
   missing CLI in the row's title. */
it("shows chat's help as a visible line under each row and names a missing CLI in the row's title", async () => {
  cliVersions.mockResolvedValueOnce({ claude: installed.claude, codex: missing.codex });
  render(<div className="composer-frame"><HarnessMenu availability={allPaths} agent="this chat" value="claudeOwn" onChange={vi.fn()} help="line" showSignIn={false} /></div>);
  await userEvent.click(screen.getByRole('button', { name: /^Agents\b/ }));
  const menu = await screen.findByRole('menu', { name: 'Who runs this chat' });
  const rows = within(menu).getAllByRole('menuitemradio');
  for (const [index, [, , payer, help]] of entries.entries()) {
    expect(within(rows[index]).getByText(help, { exact: true })).toBeVisible();
    expect(within(rows[index]).getByText(payer, { exact: true })).toBeVisible();
  }
  await waitFor(() => expect(rows[3]).toHaveAttribute('title', codexTooltip));
  expect(within(rows[3]).getByText(codexTooltip)).toHaveClass('sr-only');
  expect(rows[3]).toHaveAccessibleDescription(`your ChatGPT plan or key ${rowEntries.get('codexOwn')![3]} ${codexTooltip}`);
  expect(rows[0]).not.toHaveAttribute('title');
});

it('activates Codex sign-in with the keyboard, independently of the selected Claude row', async () => {
  personalSignInStatus.mockImplementation(async path => path === 'claudeOwn' ? 'signed_in' : 'signed_out');
  const onChange = renderMenu();
  expect(personalSignInStatus).not.toHaveBeenCalled();
  const menu = await openMenu();
  const codex = within(menu).getByRole('menuitemradio', { name: 'Codex · your sign-in' });
  expect(await within(codex).findByText('Not signed in')).toBeVisible();
  expect(personalSignInStatus.mock.calls).toEqual([['claudeOwn'], ['codexOwn']]);
  expect(within(menu).getAllByText('Signed in')).toHaveLength(4);
  const action = within(menu).getByRole('menuitem', { name: /Sign in.*Codex/ });
  act(() => codex.focus());
  await userEvent.keyboard('{ArrowDown}');
  expect(action).toHaveFocus();
  personalSignInStatus.mockResolvedValue('signed_in');
  await userEvent.keyboard('{Enter}');
  expect(openPersonalSignIn).toHaveBeenCalledExactlyOnceWith('codexOwn');
  expect(account.signIn).not.toHaveBeenCalled();
  expect(onChange).not.toHaveBeenCalled();
  expect(await within(codex).findByText('Signed in')).toBeVisible();
  expect(within(menu).queryByRole('menuitem')).toBeNull();

  await userEvent.keyboard('{Escape}');
  personalSignInStatus.mockImplementation(async path => path === 'claudeOwn' ? 'signed_out' : 'signed_in');
  const reopened = await openMenu();
  const claude = within(reopened).getByRole('menuitemradio', { name: 'Claude · your sign-in' });
  expect(await within(claude).findByText('Not signed in')).toBeVisible();
  expect(claude).toHaveAttribute('aria-checked', 'true');
});

it('lets a canceled sign-in be retried and never changes the current harness', async () => {
  personalSignInStatus.mockResolvedValue('signed_out');
  openPersonalSignIn.mockResolvedValueOnce(false);
  const onChange = renderMenu({ paths: ['codexOwn'], terminalTabs: true }, null);
  const menu = await openMenu();
  const action = await within(menu).findByRole('menuitem', { name: /Sign in.*Codex/ });
  await userEvent.click(action);
  expect(await within(menu).findByRole('alert')).toHaveTextContent(en.harnessMenu.signInFailed);
  expect(personalSignInStatus.mock.calls.every(([path]) => path === 'codexOwn')).toBe(true);
  await userEvent.click(await within(menu).findByRole('menuitem', { name: /Sign in.*Codex/ }));
  expect(openPersonalSignIn).toHaveBeenCalledTimes(2);
  expect(onChange).not.toHaveBeenCalled();
});

it.each([
  ['leaves focus to the terminal', false],
  ['gives a dialog its focus back', true],
])('closes when the Terminal panel shows the login, and %s', async (_name, inDialog) => {
  personalSignInStatus.mockResolvedValue('signed_out');
  openPersonalSignIn.mockReturnValue(new Promise(() => {}));
  const onOpenChange = vi.fn();
  const picker = <HarnessMenu availability={{ paths: ['claudeOwn'], terminalTabs: true }} agent="Build" value="claudeOwn" onChange={vi.fn()} onOpenChange={onOpenChange} />;
  render(<div {...(inDialog && { role: 'dialog', 'aria-modal': true })}>{picker}</div>);
  const menu = await openMenu();
  await userEvent.click(await within(menu).findByRole('menuitem', { name: /Sign in.*Claude/ }));
  expect(screen.getByRole('menu')).toBeVisible();
  const trigger = screen.getByRole('button', { name: /^Agents\b/, hidden: true });
  const focused = vi.fn();
  trigger.addEventListener('focus', focused);
  act(() => shell.showTab?.('s1'));
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  expect(onOpenChange.mock.calls).toEqual([[true], [false]]);
  expect(shell.showTab).toBeNull();
  // The terminal takes focus once it has loaded, unless something else took it first.
  if (inDialog) await waitFor(() => expect(trigger).toHaveFocus());
  else await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(focused).toHaveBeenCalledTimes(inDialog ? 1 : 0);
  // The next close, with Escape, gives the trigger focus as ever.
  await openMenu();
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(trigger).toHaveFocus());
});

it('opens Cowork sign-in from a signed-out MindsHub row and leaves an unknown Anton route unactionable', async () => {
  account.mindsHub = 'signed_out';
  account.anton = 'unknown';
  const onChange = renderMenu({ paths: ['codexMindsHub', 'anton'], terminalTabs: false }, 'anton');
  const menu = await openMenu();
  expect(within(within(menu).getByRole('menuitemradio', { name: 'Anton' })).getByText(en.harnessMenu.cannotCheck)).toBeVisible();
  const action = within(menu).getByRole('menuitem', { name: /Sign in.*Codex/ });
  await userEvent.click(action);
  expect(account.signIn).toHaveBeenCalledOnce();
  expect(personalSignInStatus).not.toHaveBeenCalled();
  expect(openPersonalSignIn).not.toHaveBeenCalled();
  expect(onChange).not.toHaveBeenCalled();
});

it('drops an earlier opening’s late result after the next probe fails', async () => {
  let finishOldRead!: (value: HarnessSignInState) => void;
  personalSignInStatus.mockReturnValueOnce(new Promise(resolve => { finishOldRead = resolve; }))
    .mockRejectedValueOnce(new Error('unavailable'));
  renderMenu({ paths: ['claudeOwn'], terminalTabs: true });
  const original = await openMenu();
  expect(within(original).getByText(en.harnessMenu.checking)).toBeVisible();
  await userEvent.keyboard('{Escape}');
  const menu = await openMenu();
  await act(async () => finishOldRead('signed_out'));
  expect(personalSignInStatus).toHaveBeenCalledTimes(2);
  expect(await within(menu).findByText(en.harnessMenu.cannotCheck)).toBeVisible();
  expect(within(menu).queryByRole('menuitem')).toBeNull();
});

it("offers Sign in on the panel's signed-out row, which picks nothing, and re-reads the state once it finishes", async () => {
  personalSignInStatus.mockImplementation(async path => path === 'claudeOwn' ? 'signed_in' : 'signed_out');
  const onChange = vi.fn();
  render(<HarnessPanel availability={allPaths} agent="Build" value="claudeOwn" onChange={onChange} />);
  const group = screen.getByRole('radiogroup', { name: 'Who runs Build' });
  const codex = within(group).getByRole('radio', { name: 'Codex · your sign-in' });
  expect(await within(codex).findByText('Not signed in')).toBeVisible();
  expect(within(group).getAllByText('Signed in')).toHaveLength(4);
  expect(within(group).getByRole('radio', { name: 'Claude · your sign-in' })).toHaveAccessibleDescription(rowDescription('claudeOwn'));
  // The arrows skip the button and stay on the radios. Tab reaches it.
  const claude = within(group).getByRole('radio', { name: 'Claude · your sign-in' });
  claude.focus();
  await userEvent.keyboard('{End}{Home}');
  expect(onChange.mock.calls).toEqual([['anton'], ['claudeOwn']]);
  expect(claude).toHaveFocus();
  onChange.mockClear();
  await userEvent.tab();
  expect(within(group).getByRole('button', { name: /Sign in.*Codex/ })).toHaveFocus();
  openPersonalSignIn.mockResolvedValueOnce(false);
  await userEvent.keyboard('{Enter}');
  expect(await within(group).findByRole('alert')).toHaveTextContent(en.harnessMenu.signInFailed);
  personalSignInStatus.mockResolvedValue('signed_in');
  await userEvent.click(await within(group).findByRole('button', { name: /Sign in.*Codex/ }));
  expect(await within(codex).findByText('Signed in')).toBeVisible();
  expect(openPersonalSignIn.mock.calls).toEqual([['codexOwn'], ['codexOwn']]);
  expect(within(group).queryByRole('button')).toBeNull();
  expect(within(group).queryByRole('alert')).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

it("opens Cowork sign-in from the panel's signed-out MindsHub row", async () => {
  account.mindsHub = 'signed_out';
  render(<HarnessPanel availability={{ paths: ['codexMindsHub', 'anton'], terminalTabs: false }} agent="Build" value="anton" onChange={vi.fn()} />);
  await userEvent.click(screen.getByRole('button', { name: /Sign in.*Codex/ }));
  expect(account.signIn).toHaveBeenCalledOnce();
  expect(openPersonalSignIn).not.toHaveBeenCalled();
});

it('shows an inconclusive personal state on shells without the probe', async () => {
  shell.supportsSignIn = false;
  renderMenu({ paths: ['claudeOwn'], terminalTabs: true });
  const menu = await openMenu();
  expect(within(menu).getByText(en.harnessMenu.cannotCheck)).toBeVisible();
  expect(within(menu).queryByRole('menuitem')).toBeNull();
  expect(personalSignInStatus).not.toHaveBeenCalled();
});

it('never probes personal sign-in in ordinary Cowork chat', async () => {
  render(<ChatHarnessMenu wrapper={{ current: null }} value="anton" onChange={vi.fn()} />);
  await userEvent.click(screen.getByRole('button', { name: 'Agents Anton' }));
  const menu = await screen.findByRole('menu', { name: 'Who runs this chat' });
  expect(within(menu).getAllByRole('menuitemradio')).toHaveLength(2);
  expect(personalSignInStatus).not.toHaveBeenCalled();
  expect(within(menu).queryByText('Signed in')).toBeNull();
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

/* WI-A5-HandOff: a picks panel's harness row is 52px: the name and the payer,
   then the sign-in state, on 16px lines 4px apart in the row's 8px padding.
   A button's own line height, normal, adds about 1px a line. The payer's
   smaller words sit on the name's baseline, and at a 16px line they reached
   half a pixel below it, so the payer takes a 12px line. */
it("draws a picks panel's harness rows 52px tall: two 16px lines, 4px apart, in the row's 8px padding", () => {
  const css = readFileSync(join(__dirname, 'harness-menu.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim(), body }));
  const body = (selector: string) => rules.filter(rule => rule.selector === selector).map(rule => rule.body).join(';');
  expect(body('.harness-panel__rows .harness-menu__row')).toMatch(/\bline-height: 16px;/);
  expect(body('.harness-menu__row')).toMatch(/\bpadding: 8px 10px;/);
  expect(body('.harness-panel__rows .harness-menu__line')).toMatch(/\bgap: 4px 8px;/);
  expect(body('.harness-panel__rows .harness-menu__row .harness-menu__payer')).toMatch(/\bline-height: 12px;/);
  /* The state takes the whole second line, so a row keeps its height as its check ends. */
  expect(body('.harness-panel__rows .harness-menu__status')).toMatch(/\bflex-basis: 100%;/);
  expect(body('.harness-panel__rows .harness-menu__status > span')).toMatch(/\bline-height: 16px;/);
  /* No other rule sets the line height of a row or of the words on its lines:
     the help under a row's name shows only in Cowork chat's menu, and the
     heading sits above the rows. */
  expect(rules.filter(rule => /\bline-height:/.test(rule.body)).map(rule => rule.selector))
    .toEqual(['.harness-menu__details', '.harness-panel__rows .harness-menu__row',
      '.harness-panel__rows .harness-menu__row .harness-menu__payer', '.harness-panel .harness-menu__heading',
      '.harness-panel__rows .harness-menu__status > span']);
});
