import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RepositoryAddRequest } from '../../../../shared/factory-contract';
import { countOpenFactoryAsks, countsAsOpenFactoryAsk } from '../../../../shared/factory-notifications';
import Ico from '../../components/Icons';
import { MalformedBody } from '../health/parseHelpers';
import { ask } from '../inbox/inboxFixtures';
import { BLOCKING_ASK_KINDS, parseInboxSnapshot } from '../inbox/inboxModel';
import type { Translate } from '../inbox/inboxLabels';
import { askCardHeading, type AskAgentRow } from './askHeading';
import { askRow } from './askRowsTesting';
import { FactoryAskCards } from './FactoryAskCards';
import { isRepositoryAddAsk, isWorkItemCard, parseRepositoryAdd, type FactoryAsk } from './types';

const REQUEST: RepositoryAddRequest = {
  resource_id: 'res-mindshub-frontend', name: 'mindshub_frontend', repo: 'mindsdb/mindshub_frontend',
  reason: 'The Imports page lives there, and it should show each retry.',
};
const LINE = 'Build asks to add mindshub_frontend';
const BUILD: AskAgentRow = { name: 'build-3f9a1c2e', flow_agent: 'build' };

const repositoryAdd = (fields: Partial<FactoryAsk> = {}, request: Partial<RepositoryAddRequest> = {}) => ask('add-repo', {
  kind: 'repository_add', session_id: 's1', agent_name: 'build-3f9a1c2e', work_item_id: 'wi_1', summary: 'Add mindshub_frontend',
  repository_add: { ...REQUEST, ...request }, ...fields,
});

const onAnswer = vi.fn(async () => {});
const rows = (asks: FactoryAsk[]) => <FactoryAskCards layout="rows" asks={asks} onAnswer={onAnswer} onOpenTerminal={vi.fn()}
  agentRow={() => BUILD} />;
const snapshotOf = (...asks: unknown[]) => parseInboxSnapshot({ epoch: 1, as_of_seq: 3, open_asks: asks });

afterEach(() => { vi.clearAllMocks(); });

describe("an agent's ask to add a repository", () => {
  it('reads its request from the snapshot', () => {
    const [read] = snapshotOf(repositoryAdd()).open_asks;
    expect(read.kind).toBe('repository_add');
    expect(read.repository_add).toEqual(REQUEST);
    expect(isRepositoryAddAsk(read)).toBe(true);
    /* The row reads a missing reason as no reason line. */
    expect(snapshotOf(repositoryAdd({}, { reason: '' })).open_asks[0].repository_add?.reason).toBe('');
    /* Every other ask carries none. */
    const [other] = snapshotOf(ask('other', { kind: 'question' })).open_asks;
    expect(other.repository_add).toBeUndefined();
    expect(isRepositoryAddAsk(other)).toBe(false);
  });

  it.each([
    ['no request', { repository_add: undefined }],
    ['a null request', { repository_add: null }],
    ['a request that is a list', { repository_add: [REQUEST] }],
    ['a request with no name', { repository_add: { ...REQUEST, name: '' } }],
    ['a request with no resource id', { repository_add: { ...REQUEST, resource_id: undefined } }],
    ['a request with no repo', { repository_add: { ...REQUEST, repo: 7 } }],
    ['a reason that is not text', { repository_add: { ...REQUEST, reason: null } }],
  ])('refuses a repository_add ask with %s', (_label, fields) => {
    expect(() => snapshotOf({ ...repositoryAdd(), ...fields })).toThrow(MalformedBody);
    expect(() => parseRepositoryAdd('repository_add', fields.repository_add)).toThrow(MalformedBody);
  });

  it('refuses a request on an ask of another kind', () => {
    expect(() => snapshotOf({ ...ask('q', { kind: 'question' }), repository_add: REQUEST })).toThrow(MalformedBody);
    expect(parseRepositoryAdd('question', undefined)).toBeNull();
    expect(parseRepositoryAdd('question', null)).toBeNull();
  });

  it("puts its work item under Needs you and counts on the Dock's badge, as a question does", () => {
    expect(BLOCKING_ASK_KINDS.has('repository_add')).toBe(true);
    const open = repositoryAdd();
    expect(countsAsOpenFactoryAsk(open)).toBe(true);
    expect(countOpenFactoryAsks([open, repositoryAdd({ ask_id: 'answered', state: 'answered' })], [])).toBe(1);
    /* The work item page's rows list it. */
    expect(isWorkItemCard(open)).toBe(true);
  });

  it("names the agent by its kind and the repository by its name, as the side bar's wait line reads it", () => {
    const t: Translate = (key, options) => `${key}:${JSON.stringify(options ?? {})}`;
    expect(askCardHeading(repositoryAdd(), undefined, t)).toBe('asks.repositoryAdd.asks:{"agent":"build-3f9a1c2e","name":"mindshub_frontend"}');
    expect(askCardHeading(repositoryAdd({ agent_name: null }), undefined, t)).toBe('asks.repositoryAdd.asksNoAgent:{"name":"mindshub_frontend"}');
  });
});

describe("a repository_add ask's row", () => {
  it("draws the repository icon, the kind, the line, Deny then Allow, and the reason under them, with no Details", () => {
    render(rows([repositoryAdd()]));
    expect(screen.getByText('1 waiting on you')).toBeVisible();
    const row = askRow(`Repository ${LINE}`);
    expect(row).toHaveAttribute('data-has-reason');
    /* The icon Project settings draws beside a repository (Ico.code). */
    const icon = row.querySelector('.factory-ask-row__icon');
    expect(icon).toHaveAttribute('data-kind', 'repository_add');
    const { container: settings } = render(<>{Ico.code(16)}</>);
    const paths = (svg: Element | null) => [...svg?.querySelectorAll('path') ?? []].map(path => path.getAttribute('d'));
    expect(paths(icon)).toEqual(paths(settings.querySelector('svg')));
    expect(paths(icon).length).toBeGreaterThan(0);
    expect(row.querySelector('.factory-ask-row__kind')).toHaveTextContent(/^Repository$/);
    expect(row.querySelector('.factory-ask-row__text')).toHaveTextContent(new RegExp(`^${LINE}$`));
    const reason = row.querySelector('.factory-ask-row__reason');
    expect(reason).toHaveTextContent(REQUEST.reason);
    expect(row).toHaveAccessibleDescription(REQUEST.reason);
    const buttons = within(row).getAllByRole('button');
    expect(buttons.map(button => button.textContent)).toEqual(['Deny', 'Allow']);
    expect(within(row).queryByRole('button', { name: /Details/ })).toBeNull();
    /* The reason comes after the buttons, on its own line. */
    expect(buttons[1].compareDocumentPosition(reason!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('draws no reason line for an empty reason', () => {
    render(rows([repositoryAdd({}, { reason: '  ' })]));
    const row = askRow(`Repository ${LINE}`);
    expect(row).not.toHaveAttribute('data-has-reason');
    expect(row.querySelector('.factory-ask-row__reason')).toBeNull();
  });

  it('sends allow_once on Allow', async () => {
    render(rows([repositoryAdd()]));
    await userEvent.click(within(askRow(`Repository ${LINE}`)).getByRole('button', { name: 'Allow' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('add-repo', { decision: 'allow_once' });
  });

  it('sends deny on Deny', async () => {
    render(rows([repositoryAdd()]));
    await userEvent.click(within(askRow(`Repository ${LINE}`)).getByRole('button', { name: 'Deny' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('add-repo', { decision: 'deny' });
  });

  it("keeps both buttons off while an earlier ask holds this one's answers", () => {
    render(rows([repositoryAdd({ queue_blocked: true })]));
    const row = askRow(`Repository ${LINE}`);
    expect(within(row).getByRole('button', { name: 'Allow' })).toBeDisabled();
    expect(within(row).getByRole('button', { name: 'Deny' })).toBeDisabled();
  });
});
