import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../platform/host', async (original) => ({
  ...await original<typeof import('../../../platform/host')>(),
  host: { getApiOrigin: () => 'http://sidecar.test', isWeb: false },
}));

import {
  CLAUDE_TRUST_SESSION_UNKNOWN, CLAUDE_TRUST_TARGET_UNKNOWN, FACTORY_PROJECT_CLAUDE_TRUST_PATH, type ClaudeTrustAnswers, type ClaudeTrustTarget,
} from '../../../../shared/factory-contract';
import type { ClaudeTrustReading } from '../../../../shared/factory-launch';
import {
  CLAUDE_TRUST_CHANGED_EVENT, claudeTrustDismissals, claudeTrustQuestionDue, claudeTrustRows, ClaudeTrustError,
  dismissClaudeTrustQuestion, parseClaudeTrustAnswers, readClaudeTrustAnswers, repositoryHolding,
  resetClaudeTrustDismissalsForTests, saveClaudeTrustAnswers, type ClaudeTrustFailure,
} from './claudeTrust';

const URL_ALPHA = 'http://sidecar.test' + FACTORY_PROJECT_CLAUDE_TRUST_PATH.replace('{project_id}', 'alpha');
const API: ClaudeTrustTarget = { kind: 'repository', target: 'api-1', name: 'api', folder: '/Users/me/code/api', library: false };
const WEB: ClaudeTrustTarget = { kind: 'repository', target: 'web-1', name: 'web', folder: '/Users/me/code/web', library: false };
const NOTES: ClaudeTrustTarget = { kind: 'extra_folder', target: '/Users/me/notes', name: 'notes', folder: '/Users/me/notes', library: false };
const DOCS: ClaudeTrustTarget = {
  kind: 'extra_folder', target: '/Users/me/code/api/docs', name: 'docs', folder: '/Users/me/code/api/docs', library: false,
};

const listed = (answers: ClaudeTrustAnswers['answers'] = [], targets = [API, WEB, NOTES]): ClaudeTrustAnswers => ({
  project_id: 'alpha', targets, answers,
});

function sidecar(reply: (method: string, body: unknown) => Response | Promise<Response>) {
  const sent: { method: string; url: string; body: unknown }[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const method = init?.method ?? 'GET';
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    sent.push({ method, url: String(input), body });
    if (String(input) !== URL_ALPHA && String(input) !== `${URL_ALPHA}?session_id=n1`) throw new Error(`Unexpected ${method} ${String(input)}`);
    return reply(method, body);
  });
  return sent;
}

async function failureOf(read: Promise<unknown>): Promise<ClaudeTrustFailure> {
  const error = await read.then(() => null, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(ClaudeTrustError);
  return (error as ClaudeTrustError).failure;
}

beforeEach(() => resetClaudeTrustDismissalsForTests());
afterEach(() => vi.restoreAllMocks());

describe('the trust route client', () => {
  it('reads the folders and answers from the route', async () => {
    const sent = sidecar(() => Response.json(listed([{ kind: 'repository', target: 'api-1', trusted: false }])));
    const answers = await readClaudeTrustAnswers({ projectId: 'alpha', signal: new AbortController().signal });
    expect(answers).toEqual(listed([{ kind: 'repository', target: 'api-1', trusted: false }]));
    expect(sent).toEqual([{ method: 'GET', url: URL_ALPHA, body: undefined }]);
  });

  it("reads only the folders an agent waits on with the agent's session", async () => {
    const sent = sidecar(() => Response.json(listed([], [WEB])));
    expect(await readClaudeTrustAnswers({ projectId: 'alpha', sessionId: 'n1', signal: new AbortController().signal })).toEqual(listed([], [WEB]));
    expect(sent).toEqual([{ method: 'GET', url: `${URL_ALPHA}?session_id=n1`, body: undefined }]);
  });

  /* One read per refusal code the route answers. An agent that no longer
     waits on its launch reads as failed: Answer read again finds it. */
  it.each<[string, string, ClaudeTrustFailure]>([
    ['project', 'project_not_found', 'gone'],
    ['session', CLAUDE_TRUST_SESSION_UNKNOWN, 'failed'],
  ])("reads the %s refusal of an agent's read", async (_case, detail, failure) => {
    sidecar(() => Response.json({ detail }, { status: 404 }));
    expect(await failureOf(readClaudeTrustAnswers({ projectId: 'alpha', sessionId: 'n1', signal: new AbortController().signal }))).toBe(failure);
  });

  it.each([
    ['no targets list', { project_id: 'alpha', answers: [] }],
    ['a kind the contract does not name', listed([{ kind: 'worktree' as never, target: 'api-1', trusted: true }])],
    ['a library flag that is not a boolean', { project_id: 'alpha', targets: [{ ...API, library: 'no' }], answers: [] }],
    ['an answer with no trusted flag', { project_id: 'alpha', targets: [], answers: [{ kind: 'repository', target: 'api-1' }] }],
  ])('refuses a body with %s', (_case, body) => {
    expect(() => parseClaudeTrustAnswers(body)).toThrow();
  });

  it.each<[string, () => Response, ClaudeTrustFailure]>([
    ['a 401', () => new Response(null, { status: 401 }), 'access'],
    ['a 403', () => new Response(null, { status: 403 }), 'access'],
    ['a 404 for the project', () => Response.json({ detail: 'project_not_found' }, { status: 404 }), 'gone'],
    ['a 404 for something else', () => Response.json({ detail: 'Not Found' }, { status: 404 }), 'failed'],
    ['a 422 for a target the project lost', () => Response.json({ detail: { code: CLAUDE_TRUST_TARGET_UNKNOWN } }, { status: 422 }), 'refused'],
    ['a 422 for a body the route refused', () => Response.json({ detail: [{ type: 'missing' }] }, { status: 422 }), 'failed'],
    ['a 500', () => new Response('boom', { status: 500 }), 'failed'],
    ['a body the contract does not name', () => Response.json({ project_id: 'alpha' }), 'failed'],
  ])('reads %s as %s', async (_case, reply, failure) => {
    sidecar(reply);
    expect(await failureOf(saveClaudeTrustAnswers({ projectId: 'alpha', answers: [] }))).toBe(failure);
  });

  it('reads a network failure as failed, and passes an abort through', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await failureOf(readClaudeTrustAnswers({ projectId: 'alpha', signal: new AbortController().signal }))).toBe('failed');

    const controller = new AbortController();
    controller.abort();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new DOMException('Aborted', 'AbortError'));
    await expect(readClaudeTrustAnswers({ projectId: 'alpha', signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('saves the answers, then tells every reader of the project to read again', async () => {
    const heard: unknown[] = [];
    const listen = (event: Event) => heard.push((event as CustomEvent).detail);
    window.addEventListener(CLAUDE_TRUST_CHANGED_EVENT, listen);
    try {
      const sent = sidecar((_method, body) => Response.json(listed((body as ClaudeTrustAnswers).answers)));
      const answers = [{ kind: 'repository', target: 'api-1', trusted: true }] as const;
      await saveClaudeTrustAnswers({ projectId: 'alpha', answers });
      expect(sent).toEqual([{ method: 'PUT', url: URL_ALPHA, body: { answers } }]);
      expect(heard).toEqual(['alpha']);

      sidecar(() => new Response(null, { status: 500 }));
      await saveClaudeTrustAnswers({ projectId: 'alpha', answers }).catch(() => undefined);
      expect(heard).toEqual(['alpha']);
    } finally {
      window.removeEventListener(CLAUDE_TRUST_CHANGED_EVENT, listen);
    }
  });
});

describe('claudeTrustRows', () => {
  it('lets an answer outweigh what Claude Code reads, and asks about the rest', () => {
    const readings: ClaudeTrustReading[] = [{ kind: 'trusted' }, { kind: 'trusted' }, { kind: 'not_trusted' }];
    const rows = claudeTrustRows(listed([{ kind: 'repository', target: 'api-1', trusted: false }]), readings);
    expect(rows.map((row) => [row.target.name, row.state])).toEqual([
      ['api', { kind: 'declined' }],
      ['web', { kind: 'claude_trusts' }],
      ['notes', { kind: 'ask' }],
    ]);
  });

  it('asks about every unanswered folder when Claude Code could not be read', () => {
    const rows = claudeTrustRows(listed([{ kind: 'extra_folder', target: '/Users/me/notes', trusted: true }]), null);
    expect(rows.map((row) => row.state.kind)).toEqual(['ask', 'ask', 'trusted']);
  });

  it('marks a folder with no lasting trust as asked each session, with the reason', () => {
    const rows = claudeTrustRows(listed([], [API, DOCS]), [{ kind: 'not_trusted' }, { kind: 'no_root', refused: 'inside_repository', inside: '/Users/me/code/app' }]);
    expect(rows[1].state).toEqual({ kind: 'per_session', refused: 'inside_repository' });
  });

  it('matches an answer on its kind as well as its target', () => {
    const folderNamedLikeId: ClaudeTrustTarget = { ...NOTES, target: 'api-1' };
    const rows = claudeTrustRows(listed([{ kind: 'repository', target: 'api-1', trusted: false }], [folderNamedLikeId]), null);
    expect(rows[0].state).toEqual({ kind: 'ask' });
  });
});

describe('repositoryHolding', () => {
  const rows = claudeTrustRows(listed([], [API, WEB, DOCS]), null);

  it("names the project's repository whose folder holds the folder", () => {
    expect(repositoryHolding('/Users/me/code/api/docs', rows)).toBe('api');
  });

  it('names none for a sibling that only shares the start of the name, or the folder itself', () => {
    expect(repositoryHolding('/Users/me/code/api-docs', rows)).toBeNull();
    expect(repositoryHolding('/Users/me/code/api', rows)).toBeNull();
    expect(repositoryHolding('/Users/me/elsewhere/docs', rows)).toBeNull();
  });
});

describe('when the question opens by itself', () => {
  const rows = (targets: ClaudeTrustTarget[], answers: ClaudeTrustAnswers['answers'] = []) => claudeTrustRows(listed(answers, targets), null);

  it('opens while a folder has no answer, and not once every folder has one', () => {
    expect(claudeTrustQuestionDue(claudeTrustDismissals(), 'alpha', rows([API]))).toBe(true);
    expect(claudeTrustQuestionDue(claudeTrustDismissals(), 'alpha', rows([API], [{ kind: 'repository', target: 'api-1', trusted: false }]))).toBe(false);
  });

  it('stays closed after Not now until a folder that was not listed then turns up', () => {
    dismissClaudeTrustQuestion('alpha', rows([API, NOTES]));
    expect(claudeTrustQuestionDue(claudeTrustDismissals(), 'alpha', rows([API, NOTES]))).toBe(false);
    expect(claudeTrustQuestionDue(claudeTrustDismissals(), 'alpha', rows([API, NOTES, WEB]))).toBe(true);
    expect(claudeTrustQuestionDue(claudeTrustDismissals(), 'beta', rows([API]))).toBe(true);
  });

  it('gives each dismissal a new value, so a reader subscribed to it draws again', () => {
    const before = claudeTrustDismissals();
    dismissClaudeTrustQuestion('alpha', rows([API]));
    expect(claudeTrustDismissals()).not.toBe(before);
  });
});
