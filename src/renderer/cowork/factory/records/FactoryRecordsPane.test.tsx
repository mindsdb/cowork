import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FactoryRecordsDeleteResult, FactoryRecordsPending } from '../../../../shared/factory-records';
import type { MindsOrg } from '../../../../shared/minds-orgs';
import { FactoryRecordsPane, FactoryRecordsSettings, pendingRecordsLines } from './FactoryRecordsPane';
import { onRecordsDelete, type RecordsDelete } from './recordsDeletes';

/* The pane reads `host.factoryRecords`; useMindsOrgs, which the Settings
   wrapper calls for real, reads the organizations through the named exports. */
const hostMock = vi.hoisted(() => ({
  host: { factoryRecords: null as unknown },
  isElectron: true,
  mindshubListOrgs: vi.fn(),
  mindshubSwitchOrg: vi.fn(),
}));
vi.mock('../../../platform/host', () => hostMock);

afterEach(() => {
  hostMock.host.factoryRecords = null;
  hostMock.mindshubListOrgs.mockReset();
});

const acme: MindsOrg = { id: 'org-acme', name: 'acme', displayName: 'Acme Labs', isPersonal: false };
const personal: MindsOrg = { id: 'org-me', name: 'personal_u1', displayName: 'Personal Organization', isPersonal: true };
const unnamed = 'Records Cowork can’t tie to an organization are still on this Mac.';
const unnamedUnmarked = 'Records Cowork can’t tie to an organization are still on this Mac. Delete all records again to delete them.';
const acmeLine = 'Acme Labs still holds records. It deletes them at its next start.';
const acmeUnmarkedLine = 'Acme Labs still holds records. Delete all records again to delete them.';
const notServedAgain = 'An organization you’re no longer in still holds records on this Mac. Cowork deletes them the next time it starts.';

/* Main's list of stores that each hold the records marker. */
function marked(...orgIds: (string | null)[]): FactoryRecordsPending {
  return { stores: orgIds.map((orgId) => ({ orgId, state: 'marked' as const })) };
}

/* The app namespace's one key organizationLabel reads. */
const appT = (key: string) => (key === 'orgs.personal' ? 'Personal' : key);

function bridge(answers: { pending?: FactoryRecordsPending[]; deleteAll?: () => Promise<FactoryRecordsDeleteResult> } = {}) {
  const pendings = [...(answers.pending ?? [marked()])];
  return {
    pending: vi.fn(async () => (pendings.length > 1 ? pendings.shift()! : pendings[0])),
    deleteAll: vi.fn(answers.deleteAll ?? (async (): Promise<FactoryRecordsDeleteResult> => ({ ok: true }))),
  };
}

describe('pendingRecordsLines', () => {
  it('names each organization the person belongs to, as organizationLabel prints it', () => {
    expect(pendingRecordsLines(marked('org-acme', 'org-me'), [acme, personal], appT)).toEqual([
      { kind: 'named', id: 'org-acme', name: 'Acme Labs', marked: true },
      { kind: 'named', id: 'org-me', name: 'Personal', marked: true },
    ]);
  });

  it('keeps two organizations that print the same name apart by their ids', () => {
    const twin: MindsOrg = { ...acme, id: 'org-acme-2' };
    expect(pendingRecordsLines(marked('org-acme', 'org-acme-2'), [acme, twin], appT)).toEqual([
      { kind: 'named', id: 'org-acme', name: 'Acme Labs', marked: true },
      { kind: 'named', id: 'org-acme-2', name: 'Acme Labs', marked: true },
    ]);
  });

  it('collapses stores it can’t name into one unnamed line at the end', () => {
    const lines = pendingRecordsLines(marked(null, 'org-gone', 'org-acme', null), [acme], appT);
    expect(lines).toEqual([{ kind: 'named', id: 'org-acme', name: 'Acme Labs', marked: true }, { kind: 'unnamed', marked: true }]);
  });

  it('reads an organization with no name as unnamed, and lists a repeated id once', () => {
    const blank: MindsOrg = { id: 'org-blank', name: '', displayName: '', isPersonal: false };
    expect(pendingRecordsLines(marked('org-blank'), [blank], appT)).toEqual([{ kind: 'unnamed', marked: true }]);
    expect(pendingRecordsLines(marked('org-acme', 'org-acme'), [acme], appT)).toEqual([{ kind: 'named', id: 'org-acme', name: 'Acme Labs', marked: true }]);
  });

  it('has no lines when no store holds a marker', () => {
    expect(pendingRecordsLines(marked(), [acme], appT)).toEqual([]);
  });

  it('says when Delete all couldn’t mark a store, and gives the stores of organizations the person left one line', () => {
    const pending: FactoryRecordsPending = { stores: [
      { orgId: 'org-left', state: 'not-served-again' }, { orgId: null, state: 'unmarked' },
      { orgId: 'org-acme', state: 'unmarked' }, { orgId: 'org-me', state: 'marked' }, { orgId: 'org-gone', state: 'not-served-again' },
    ] };
    expect(pendingRecordsLines(pending, [acme, personal], appT)).toEqual([
      { kind: 'named', id: 'org-acme', name: 'Acme Labs', marked: false },
      { kind: 'named', id: 'org-me', name: 'Personal', marked: true },
      { kind: 'not-served-again' },
      { kind: 'unnamed', marked: false },
    ]);
  });

  /* Nothing deletes an unmarked store's records until a later Delete all
     marks it, so the unnamed line asks for one when any store it stands for
     is unmarked: a bucket, an unclaimed root, or an organization the person's
     list doesn't hold. */
  it('asks for another Delete all on the unnamed line when a store it can’t name is unmarked', () => {
    for (const orgId of [null, 'org-gone']) {
      const pending: FactoryRecordsPending = { stores: [{ orgId: 'org-other', state: 'marked' }, { orgId, state: 'unmarked' }] };
      expect(pendingRecordsLines(pending, [acme], appT)).toEqual([{ kind: 'unnamed', marked: false }]);
    }
  });
});

describe('Settings › Factory › Records', () => {
  it('shows the lead, the On this Mac card and the Delete all row, and reads the pending list when it opens', async () => {
    const service = bridge({ pending: [marked('org-acme', null)] });
    render(<FactoryRecordsPane bridge={service} orgs={[acme]} />);
    const pane = screen.getByRole('region', { name: 'Records' });
    expect(within(pane).getByText('What agents did, their time and cost, and Cowork’s copies of their transcripts, kept on this Mac.'))
      .toBeInTheDocument();
    const card = within(pane).getByRole('group', { name: 'On this Mac' });
    expect(within(card).getByText('Delete all records')).toBeInTheDocument();
    const button = within(card).getByRole('button', { name: 'Delete all records…' });
    expect(button).toHaveAccessibleDescription('Every agent’s chat view, time and cost, and transcript copy. Running agents keep running.');
    expect(within(pane).queryByText(/Keep records for/)).toBeNull();
    const status = within(pane).getByRole('status');
    expect(await within(status).findByText(acmeLine)).toBeInTheDocument();
    expect(within(status).getByText(unnamed)).toBeInTheDocument();
    expect(service.pending).toHaveBeenCalledTimes(1);
    expect(service.deleteAll).not.toHaveBeenCalled();
  });

  it('asks before it deletes, and Cancel deletes nothing', async () => {
    const service = bridge();
    const user = userEvent.setup();
    render(<FactoryRecordsPane bridge={service} orgs={[]} />);
    await user.click(screen.getByRole('button', { name: 'Delete all records…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete all of Factory’s records?' });
    expect(within(dialog).getByText('This deletes every agent’s chat view, its time and cost, and Cowork’s copies of the transcripts, from this Mac. Your work items, findings, notes and PRs stay.'))
      .toBeInTheDocument();
    expect(within(dialog).getByText('You can’t undo this.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(service.deleteAll).not.toHaveBeenCalled();
  });

  it('deletes once on confirm, closes the confirm, and reads the pending list again', async () => {
    const service = bridge({ pending: [marked(), marked('org-acme')] });
    const user = userEvent.setup();
    render(<FactoryRecordsPane bridge={service} orgs={[acme]} />);
    await waitFor(() => expect(service.pending).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: 'Delete all records…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete all of Factory’s records?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete all records' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(service.deleteAll).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Acme Labs still holds records. It deletes them at its next start.')).toBeInTheDocument();
    expect(service.pending).toHaveBeenCalledTimes(2);
  });

  it('keeps the confirm open with the failure line when main answers a failure or refuses', async () => {
    for (const deleteAll of [
      async (): Promise<FactoryRecordsDeleteResult> => ({ ok: false, failure: 'refused' }),
      async (): Promise<FactoryRecordsDeleteResult> => { throw new Error('refused'); },
    ]) {
      const service = bridge({ deleteAll });
      const user = userEvent.setup();
      const view = render(<FactoryRecordsPane bridge={service} orgs={[]} />);
      await user.click(screen.getByRole('button', { name: 'Delete all records…' }));
      const dialog = await screen.findByRole('dialog', { name: 'Delete all of Factory’s records?' });
      await user.click(within(dialog).getByRole('button', { name: 'Delete all records' }));
      expect(await within(dialog).findByText('Cowork couldn’t delete all of the records. Try again.')).toBeInTheDocument();
      expect(screen.getByRole('dialog')).toBe(dialog);
      expect(service.deleteAll).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(service.pending).toHaveBeenCalledTimes(2));
      view.unmount();
    }
  });

  /* The served store's delete committed on ok and on `incomplete`, and only
     then did desktop main drop the unsent Chat text. */
  it("tells every open agent's Chat once Delete all answers, deleted or not, and whether it committed", async () => {
    const heard: RecordsDelete[] = [];
    const stop = onRecordsDelete(scope => heard.push(scope));
    for (const deleteAll of [
      async (): Promise<FactoryRecordsDeleteResult> => ({ ok: true }),
      async (): Promise<FactoryRecordsDeleteResult> => { throw new Error('refused'); },
      async (): Promise<FactoryRecordsDeleteResult> => ({ ok: false, failure: 'incomplete' }),
      async (): Promise<FactoryRecordsDeleteResult> => ({ ok: false, failure: 'refused' }),
      async (): Promise<FactoryRecordsDeleteResult> => ({ ok: false, failure: 'unanswered' }),
      async (): Promise<FactoryRecordsDeleteResult> => ({ ok: false, failure: 'unavailable' }),
    ]) {
      const service = bridge({ deleteAll });
      const user = userEvent.setup();
      const view = render(<FactoryRecordsPane bridge={service} orgs={[]} />);
      await user.click(screen.getByRole('button', { name: 'Delete all records…' }));
      const dialog = await screen.findByRole('dialog', { name: 'Delete all of Factory’s records?' });
      const before = heard.length;
      await user.click(within(dialog).getByRole('button', { name: 'Delete all records' }));
      await waitFor(() => expect(heard).toHaveLength(before + 1));
      view.unmount();
    }
    stop();
    expect(heard).toEqual([true, false, true, false, false, false].map(committed => ({ kind: 'all', committed })));
  });

  it('turns the button off without a bridge', () => {
    render(<FactoryRecordsPane bridge={null} orgs={[]} />);
    expect(screen.getByRole('button', { name: 'Delete all records…' })).toBeDisabled();
  });

  it('sizes Delete all records… as the board’s button: 30px tall with 12px at each side, over .btn.sm', () => {
    render(<FactoryRecordsPane bridge={null} orgs={[]} />);
    expect(screen.getByRole('button', { name: 'Delete all records…' })).toHaveClass('btn', 'danger', 'sm', 'factory-records__delete');
    const css = readFileSync(resolve(process.cwd(), 'src/renderer/cowork/factory/records/FactoryRecordsPane.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(/\.btn\.sm\.factory-records__delete\s*\{\s*height:\s*30px;\s*padding:\s*0 12px;\s*\}/);
  });

  it('lists the stores that still hold records under Delete all’s text, each after a clock, as F-Records-v2-Pending draws it', async () => {
    render(<FactoryRecordsPane bridge={bridge({ pending: [marked('org-acme', null)] })} orgs={[acme]} />);
    const card = screen.getByRole('group', { name: 'On this Mac' });
    const status = within(card).getByRole('status');
    const line = await within(status).findByText(acmeLine);
    /* The row's text column holds the title, the text and then the lines;
       the button sits alone in the row's 340px column. */
    const text = status.parentElement!;
    expect(within(text).getByText('Delete all records')).toBeInTheDocument();
    expect(within(text).queryByRole('button')).toBeNull();
    expect(text.parentElement).toHaveClass('grid', 'grid-cols-[1fr_340px]', 'items-center');
    expect(status).toHaveClass('mt-2', 'gap-1');
    for (const each of [line, within(status).getByText(unnamed)]) {
      const row = each.closest('p')!;
      expect(row).toHaveClass('flex', 'items-start', 'gap-2');
      expect(row.querySelector('svg.lucide-clock')).toHaveAttribute('width', '14');
    }
  });

  it('puts 6px between the title and its lead, as the board does', () => {
    render(<FactoryRecordsPane bridge={null} orgs={[]} />);
    expect(screen.getByText('What agents did, their time and cost, and Cowork’s copies of their transcripts, kept on this Mac.'))
      .toHaveClass('mt-1.5');
  });

  it('lists two organizations that print the same name as two lines, with no clash of keys', async () => {
    const twin: MindsOrg = { ...acme, id: 'org-acme-2' };
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(<FactoryRecordsPane bridge={bridge({ pending: [marked('org-acme', 'org-acme-2')] })} orgs={[acme, twin]} />);
      const status = screen.getByRole('status');
      await waitFor(() => expect(within(status).getAllByText(acmeLine)).toHaveLength(2));
      expect(error.mock.calls.flat().map(String).join('\n')).not.toMatch(/same key/);
    } finally {
      error.mockRestore();
    }
  });

  it('prints the unmarked and left lines, and names no organization in either catch-all line', async () => {
    const pending: FactoryRecordsPending = { stores: [
      { orgId: 'org-acme', state: 'unmarked' }, { orgId: 'org-left', state: 'not-served-again' }, { orgId: null, state: 'marked' },
    ] };
    render(<FactoryRecordsPane bridge={bridge({ pending: [pending] })} orgs={[acme]} />);
    const status = screen.getByRole('status');
    expect(await within(status).findByText(acmeUnmarkedLine)).toBeInTheDocument();
    expect(within(status).getByText(notServedAgain)).toBeInTheDocument();
    expect(within(status).getByText(unnamed)).toBeInTheDocument();
    expect(within(status).queryByText(/Another organization/)).toBeNull();
  });

  it('asks for another Delete all on the unnamed line when a store it stands for is unmarked', async () => {
    const pending: FactoryRecordsPending = { stores: [{ orgId: null, state: 'marked' }, { orgId: null, state: 'unmarked' }] };
    render(<FactoryRecordsPane bridge={bridge({ pending: [pending] })} orgs={[acme]} />);
    const status = screen.getByRole('status');
    expect(await within(status).findByText(unnamedUnmarked)).toBeInTheDocument();
    expect(within(status).queryByText(unnamed)).toBeNull();
  });

  /* A live region that is display:none while empty isn't one a screen
     reader watches, so the lines that land in it go unannounced. */
  it('keeps the live region rendered while it is empty', async () => {
    const service = bridge();
    render(<FactoryRecordsPane bridge={service} orgs={[acme]} />);
    await waitFor(() => expect(service.pending).toHaveBeenCalledTimes(1));
    const status = screen.getByRole('status');
    expect(status).toBeEmptyDOMElement();
    expect(status.className).not.toMatch(/(^|\s)(empty:)?hidden(\s|$)/);
    expect(status).not.toHaveClass('mt-2');
  });

  it('shows Deleting… on the confirm while Delete all runs', async () => {
    let finish!: (result: FactoryRecordsDeleteResult) => void;
    const service = bridge({ deleteAll: () => new Promise((settle) => { finish = settle; }) });
    const user = userEvent.setup();
    render(<FactoryRecordsPane bridge={service} orgs={[]} />);
    await user.click(screen.getByRole('button', { name: 'Delete all records…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete all of Factory’s records?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete all records' }));
    expect(await within(dialog).findByText('Deleting…')).toBeInTheDocument();
    await act(async () => { finish({ ok: true }); });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('lists nothing until the organizations are in, then names them', async () => {
    const service = bridge({ pending: [marked('org-acme')] });
    const view = render(<FactoryRecordsPane bridge={service} orgs={null} />);
    await waitFor(() => expect(service.pending).toHaveBeenCalledTimes(1));
    await act(async () => {});
    const status = screen.getByRole('status');
    expect(status).toBeEmptyDOMElement();

    view.rerender(<FactoryRecordsPane bridge={service} orgs={[acme]} />);

    expect(within(status).getByText(acmeLine)).toBeInTheDocument();
    expect(within(status).queryByText(unnamed)).toBeNull();
  });
});

describe('FactoryRecordsSettings', () => {
  it('holds the pending list until the organization read lands, so the person’s own store never reads as another’s', async () => {
    let answer!: (list: { orgs: MindsOrg[]; activeOrgId: string | null }) => void;
    hostMock.mindshubListOrgs.mockImplementationOnce(() => new Promise((settle) => { answer = settle; }));
    const service = bridge({ pending: [marked('org-acme')] });
    hostMock.host.factoryRecords = service;

    render(<FactoryRecordsSettings accountUser={{ sub: 'user-1' }} accountKey="user-1:org-acme" />);
    await waitFor(() => expect(service.pending).toHaveBeenCalledTimes(1));
    await act(async () => {});
    const status = screen.getByRole('status');
    expect(status).toBeEmptyDOMElement();

    await act(async () => { answer({ orgs: [acme], activeOrgId: 'org-acme' }); });

    expect(within(status).getByText(acmeLine)).toBeInTheDocument();
    expect(within(status).queryByText(unnamed)).toBeNull();
  });

  it('shows the unnamed line once a read lands that doesn’t hold the organization', async () => {
    hostMock.mindshubListOrgs.mockResolvedValueOnce({ orgs: [], activeOrgId: null });
    hostMock.host.factoryRecords = bridge({ pending: [marked('org-acme')] });

    render(<FactoryRecordsSettings accountUser={{ sub: 'user-1' }} accountKey="user-1:org-acme" />);

    expect(await within(screen.getByRole('status')).findByText(unnamed)).toBeInTheDocument();
  });

  it('shows no lines while the account token still loads, though main reports a store', async () => {
    const service = bridge({ pending: [marked('org-acme')] });
    hostMock.host.factoryRecords = service;

    render(<FactoryRecordsSettings accountUser={null} accountKey={null} />);
    await waitFor(() => expect(service.pending).toHaveBeenCalledTimes(1));
    await act(async () => {});

    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(hostMock.mindshubListOrgs).not.toHaveBeenCalled();
  });

  /* Settings reads its own account token, so App's account key can name the
     identity while this one still loads. */
  it('names the person’s own organization once the identity’s read lands', async () => {
    let answer!: (list: { orgs: MindsOrg[]; activeOrgId: string | null }) => void;
    hostMock.mindshubListOrgs.mockImplementationOnce(() => new Promise((settle) => { answer = settle; }));
    const service = bridge({ pending: [marked('org-acme')] });
    hostMock.host.factoryRecords = service;

    const view = render(<FactoryRecordsSettings accountUser={null} accountKey="user-1:org-acme" />);
    const status = screen.getByRole('status');
    await waitFor(() => expect(service.pending).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(status).toBeEmptyDOMElement();

    view.rerender(<FactoryRecordsSettings accountUser={{ sub: 'user-1' }} accountKey="user-1:org-acme" />);
    await act(async () => {});
    expect(status).toBeEmptyDOMElement();

    await act(async () => { answer({ orgs: [acme], activeOrgId: 'org-acme' }); });

    expect(within(status).getByText(acmeLine)).toBeInTheDocument();
    expect(within(status).queryByText(unnamed)).toBeNull();
  });
});
