import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FACTORY_PROJECT_SHARED_CONTEXT_PATH } from '../../../../shared/factory-contract';

vi.mock('../../../platform/host', async (original) => ({
  ...await original<typeof import('../../../platform/host')>(),
  host: { getApiOrigin: () => 'http://sidecar.test', isWeb: false, homeDir: '/Users/alex' },
}));

import { FactoryProjectSharedContextRow, useSharedContextDraft, type SharedContextDraft } from './FactoryProjectSharedContextRow';
import { parseSharedContext } from './sharedContext';

const ROUTE = 'http://sidecar.test' + FACTORY_PROJECT_SHARED_CONTEXT_PATH.replace('{project_id}', 'alpha');
const LEAD = 'Agents can read this project’s pages and its other agents’ notes and findings.';

type Route = (body: unknown) => Response | Promise<Response>;
interface SentRequest { method: string; body: unknown }

const answer = (enabled: boolean) => Response.json({ project_id: 'alpha', enabled });

/* The sidecar's shared-context route. Any other request fails the test. */
function sidecar(routes: { get: Route; patch?: Route }): SentRequest[] {
  const sent: SentRequest[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const method = init?.method ?? 'GET';
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    sent.push({ method, body });
    const route = String(input) === ROUTE ? (method === 'GET' ? routes.get : method === 'PATCH' ? routes.patch : undefined) : undefined;
    if (!route) throw new Error(`Unexpected ${method} ${String(input)}`);
    return route(body);
  });
  return sent;
}

/* A dialog as the hosts hold the row: its draft outlives the row, which the
   dialog drops while it hides. */
let draft: SharedContextDraft;
function Dialog({ disabled }: { disabled?: boolean }) {
  const held = useSharedContextDraft('alpha');
  useEffect(() => { draft = held; });
  const [shown, setShown] = useState(true);
  return <>
    <button type="button" onClick={() => setShown(!shown)}>Hide or show</button>
    {shown && <FactoryProjectSharedContextRow projectId="alpha" disabled={disabled} draft={held} />}
  </>;
}

const toggle = () => screen.getByRole('switch', { name: 'Shared context' });
const dialogSave = async () => {
  let saved: boolean | undefined;
  await act(async () => { saved = await draft.pendingSaveRef.current?.(); });
  return saved;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('FactoryProjectSharedContextRow', () => {
  it('shows the saved setting, held off and disabled until its read lands', async () => {
    let reply!: (response: Response) => void;
    sidecar({ get: () => new Promise((resolve) => { reply = resolve; }) });
    render(<Dialog />);
    expect(toggle()).not.toBeChecked();
    expect(toggle()).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('Loading Shared context…');
    expect(toggle()).toHaveAccessibleDescription(LEAD);
    await act(async () => reply(answer(true)));
    expect(toggle()).toBeChecked();
    expect(toggle()).not.toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('');
  });

  it("leaves a changed switch for the dialog's Save, which saves it once", async () => {
    const user = userEvent.setup({ delay: null });
    const sent = sidecar({ get: () => answer(false), patch: (body) => answer((body as { enabled: boolean }).enabled) });
    render(<Dialog />);
    await waitFor(() => expect(toggle()).not.toHaveAttribute('aria-disabled', 'true'));
    expect(draft.pendingSaveRef.current).toBeNull();
    await user.click(toggle());
    expect(toggle()).toBeChecked();
    expect(sent.filter((request) => request.method === 'PATCH')).toEqual([]);
    expect(await dialogSave()).toBe(true);
    expect(sent.filter((request) => request.method === 'PATCH')).toEqual([{ method: 'PATCH', body: { enabled: true } }]);
    expect(draft.value).toBeNull();
    expect(draft.pendingSaveRef.current).toBeNull();
    expect(toggle()).toBeChecked();
  });

  it('leaves nothing to save once the switch is back where it was saved', async () => {
    const user = userEvent.setup({ delay: null });
    const sent = sidecar({ get: () => answer(true) });
    render(<Dialog />);
    await waitFor(() => expect(toggle()).toBeChecked());
    await user.click(toggle());
    expect(draft.pendingSaveRef.current).not.toBeNull();
    await user.click(toggle());
    expect(draft.pendingSaveRef.current).toBeNull();
    expect(sent.map((request) => request.method)).toEqual(['GET']);
  });

  it('keeps an unsaved switch while the dialog hides and comes back', async () => {
    const user = userEvent.setup({ delay: null });
    sidecar({ get: () => answer(false) });
    render(<Dialog />);
    await waitFor(() => expect(toggle()).not.toHaveAttribute('aria-disabled', 'true'));
    await user.click(toggle());
    await user.click(screen.getByRole('button', { name: 'Hide or show' }));
    expect(screen.queryByRole('switch')).toBeNull();
    expect(draft.pendingSaveRef.current).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Hide or show' }));
    await waitFor(() => expect(toggle()).not.toHaveAttribute('aria-disabled', 'true'));
    expect(toggle()).toBeChecked();
    expect(draft.pendingSaveRef.current).not.toBeNull();
  });

  it.each([
    [403, {}, 'Reopen these settings in the signed-in Cowork window.'],
    [404, { detail: 'project_not_found' }, 'This project no longer exists.'],
    [500, { detail: 'database is locked' }, 'Couldn’t save Shared context. Try again.'],
  ])('keeps the switch and says why when a save answers %i', async (status, body, line) => {
    const user = userEvent.setup({ delay: null });
    sidecar({ get: () => answer(false), patch: () => Response.json(body, { status }) });
    render(<Dialog />);
    await waitFor(() => expect(toggle()).not.toHaveAttribute('aria-disabled', 'true'));
    await user.click(toggle());
    expect(await dialogSave()).toBe(false);
    const row = screen.getByRole('group', { name: 'Shared context' });
    expect(within(row).getByRole('alert')).toHaveTextContent(line);
    expect(toggle()).toBeChecked();
    expect(toggle()).toHaveAccessibleDescription(`${LEAD} ${line}`);
    expect(draft.value).toBe(true);
  });

  it('offers Try again after a failed read, and reads again', async () => {
    const user = userEvent.setup({ delay: null });
    let fail = true;
    sidecar({ get: () => fail ? Response.json({ detail: 'boom' }, { status: 500 }) : answer(true) });
    render(<Dialog />);
    expect(await screen.findByText('Couldn’t load this project’s Shared context setting.')).toBeVisible();
    expect(toggle()).toHaveAttribute('aria-disabled', 'true');
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(toggle()).toBeChecked());
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('says the project is gone, with no Try again, when the read answers 404', async () => {
    sidecar({ get: () => Response.json({ detail: 'project_not_found' }, { status: 404 }) });
    render(<Dialog />);
    expect(await screen.findByText('This project no longer exists.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(toggle()).toHaveAttribute('aria-disabled', 'true');
  });

  it('turns the switch off while the dialog is busy', async () => {
    sidecar({ get: () => answer(false) });
    render(<Dialog disabled />);
    await screen.findByRole('switch');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(''));
    expect(toggle()).toHaveAttribute('aria-disabled', 'true');
  });

  it('starts another project with no draft', () => {
    const drafts: SharedContextDraft[] = [];
    function Host({ projectId }: { projectId: string }) {
      const held = useSharedContextDraft(projectId);
      useEffect(() => { drafts.push(held); });
      return null;
    }
    const { rerender } = render(<Host projectId="alpha" />);
    act(() => drafts.at(-1)!.set(true));
    expect(drafts.at(-1)!.value).toBe(true);
    rerender(<Host projectId="beta" />);
    expect(drafts.at(-1)!.value).toBeNull();
  });
});

describe('parseSharedContext', () => {
  it.each([{ project_id: 'alpha' }, { project_id: 'alpha', enabled: 'true' }, { enabled: true }, null, []])(
    'refuses %j', (body) => {
      expect(() => parseSharedContext(body)).toThrow();
    });

  it('reads the setting', () => {
    expect(parseSharedContext({ project_id: 'alpha', enabled: true })).toEqual({ project_id: 'alpha', enabled: true });
  });
});
