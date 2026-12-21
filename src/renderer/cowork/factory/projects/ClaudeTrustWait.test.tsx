import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { platform, readClaudeTrust, startAgain } = vi.hoisted(() => ({
  platform: { id: 'darwin', electron: true },
  readClaudeTrust: vi.fn(),
  startAgain: vi.fn(),
}));

vi.mock('../factoryVersion', async (importOriginal) => ({
  ...await importOriginal<typeof import('../factoryVersion')>(), fetchFactoryVersion: vi.fn(),
}));
vi.mock('../../../platform/host', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../platform/host')>(),
  host: {
    get isElectron() { return platform.electron; },
    isWeb: false, homeDir: '/Users/me', getApiOrigin: () => 'http://sidecar.test', getPlatform: () => platform.id,
  },
  factoryLaunch: { readClaudeTrust, startAgain },
}));

import { FACTORY_PROJECT_CLAUDE_TRUST_PATH, type ClaudeTrustAnswer, type ClaudeTrustWaitFolder } from '../../../../shared/factory-contract';
import { FACTORY_API_BASELINE_MARKER, fetchFactoryVersion } from '../factoryVersion';
import { resetFactoryVersionStoreForTests } from '../useFactoryVersion';
import { ClaudeTrustWaitQuestion } from './ClaudeTrustWait';

const TRUST_URL = 'http://sidecar.test' + FACTORY_PROJECT_CLAUDE_TRUST_PATH.replace('{project_id}', 'p1');
const TITLE = 'Trust these folders for Claude Code?';
const SAVE = 'Save and start Build again';
const ANTON: ClaudeTrustWaitFolder = {
  kind: 'repository', target: 'anton-1', name: 'mindsdb/anton', folder: '/Users/me/wt/anton', library: false, working: true, answerable: true,
};

let answers: ClaudeTrustAnswer[];
let refuseSave: boolean;
let sent: { method: string; url: string; body: unknown }[];

/* The sidecar's trust route for Project p1, which holds one repository. */
function sidecar() {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    if (url !== TRUST_URL && url !== `${TRUST_URL}?session_id=n1`) throw new Error(`Unexpected ${url}`);
    const method = init?.method ?? 'GET';
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as { answers: ClaudeTrustAnswer[] };
    sent.push({ method, url, body });
    if (method === 'PUT' && refuseSave) {
      return Response.json({ detail: { code: 'claude_trust_target_unknown', kind: 'repository', target: 'anton-1' } }, { status: 422 });
    }
    if (method === 'PUT') answers = body!.answers;
    return Response.json({
      project_id: 'p1', targets: [{ kind: 'repository', target: 'anton-1', name: 'mindsdb/anton', folder: '/Users/me/code/anton', library: false }],
      answers,
    });
  });
}

beforeEach(() => {
  resetFactoryVersionStoreForTests();
  platform.id = 'darwin';
  platform.electron = true;
  vi.mocked(fetchFactoryVersion).mockReset().mockResolvedValue({
    kind: 'version', version: '0123456789ab', markers: [FACTORY_API_BASELINE_MARKER, 'claude-folder-trust'], branch: null, commit: null,
  });
  answers = [];
  refuseSave = false;
  sent = [];
  readClaudeTrust.mockReset().mockImplementation(async (paths: string[]) => paths.map(() => ({ kind: 'not_trusted' })));
  startAgain.mockReset().mockResolvedValue({ ok: true });
  sidecar();
});
afterEach(() => vi.restoreAllMocks());

describe('ClaudeTrustWaitQuestion', () => {
  function show() {
    const onClose = vi.fn();
    render(<ClaudeTrustWaitQuestion projectId="p1" sessionId="n1" agentName="Build" onClose={onClose} />);
    return { onClose };
  }

  it("opens on the Project's folders, saves the answer, then starts the agent again once by its session", async () => {
    const user = userEvent.setup();
    const { onClose } = show();
    const dialog = await screen.findByRole('dialog', { name: TITLE });
    expect(within(dialog).getByText(/^Build waits for Claude Code to trust these folders\./)).toBeVisible();
    expect(startAgain).not.toHaveBeenCalled();
    await user.click(within(within(dialog).getByRole('group', { name: 'mindsdb/anton' })).getByRole('button', { name: 'Trust' }));
    await user.click(within(dialog).getByRole('button', { name: SAVE }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(sent.filter((request) => request.method === 'PUT').map((request) => request.body)).toEqual([
      { answers: [{ kind: 'repository', target: 'anton-1', trusted: true }] },
    ]);
    expect(startAgain).toHaveBeenCalledOnce();
    expect(startAgain).toHaveBeenCalledWith('n1');
    /* Each read lists only the folders the agent waits on; the save names the Project alone. */
    expect(sent.map((request) => [request.method, request.url])).toEqual([
      ['GET', `${TRUST_URL}?session_id=n1`], ['PUT', TRUST_URL], ['GET', `${TRUST_URL}?session_id=n1`],
    ]);
  });

  it('starts nothing when the save is refused, and reads the folders again', async () => {
    const user = userEvent.setup();
    refuseSave = true;
    const { onClose } = show();
    const dialog = await screen.findByRole('dialog', { name: TITLE });
    await user.click(within(dialog).getByRole('button', { name: 'Trust all' }));
    await user.click(within(dialog).getByRole('button', { name: SAVE }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('A folder here is no longer in this project');
    await waitFor(() => expect(sent.filter((request) => request.method === 'GET')).toHaveLength(2));
    expect(startAgain).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows nothing until the Project's folders are read, so no Save can start the agent before they show", async () => {
    let answer!: (response: Response) => void;
    vi.mocked(globalThis.fetch).mockImplementationOnce(() => new Promise<Response>((resolve) => { answer = resolve; }));
    show();
    await waitFor(() => expect(answer).toBeDefined());
    expect(screen.queryByRole('dialog')).toBeNull();
    answer(Response.json({
      project_id: 'p1', targets: [{ kind: 'repository', target: 'anton-1', name: 'mindsdb/anton', folder: '/Users/me/code/anton', library: false }],
      answers: [],
    }));
    const dialog = await screen.findByRole('dialog', { name: TITLE });
    expect(within(dialog).getByRole('button', { name: SAVE })).toBeDisabled();
  });

  it("says the Project's folders couldn't be read, with Save off", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue(new Response('down', { status: 503 }));
    show();
    const dialog = await screen.findByRole('dialog', { name: TITLE });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Couldn’t read this project’s folders.');
    expect(within(dialog).getByRole('button', { name: SAVE })).toBeDisabled();
  });

  it.each<[string, Awaited<ReturnType<typeof fetchFactoryVersion>>]>([
    ['could not be read', { kind: 'failed' }],
    ['names no trust route', { kind: 'version', version: '0123456789ab', markers: [FACTORY_API_BASELINE_MARKER], branch: null, commit: null }],
  ])("says the folders couldn't be read when the sidecar's version %s, so Answer never draws nothing", async (_case, version) => {
    vi.mocked(fetchFactoryVersion).mockResolvedValue(version);
    show();
    const dialog = await screen.findByRole('dialog', { name: TITLE });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Couldn’t read this project’s folders.');
    expect(within(dialog).getByRole('button', { name: SAVE })).toBeDisabled();
    expect(sent).toEqual([]);
  });

  it('offers only Trust on the folder the agent works in', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async () => Response.json({ project_id: 'p1', targets: [ANTON], answers: [] }));
    show();
    const dialog = await screen.findByRole('dialog', { name: TITLE });
    const working = within(dialog).getByRole('group', { name: 'mindsdb/anton' });
    expect(within(working).getByRole('button', { name: 'Trust' })).toBeVisible();
    expect(within(working).queryByRole('button', { name: 'Don’t trust' })).toBeNull();
    expect(within(dialog).getByText('Claude Code always asks about the folder Build works in.')).toBeVisible();
  });
});
