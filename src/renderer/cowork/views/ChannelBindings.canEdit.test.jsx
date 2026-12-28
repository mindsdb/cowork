import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// The server marks each route with `can_edit`: only its creator or an org
// admin may change it, so other members' rows must not offer edits that end
// in a 403.
const MINE = { id: 'b-mine', channel_type: 'discord', external_group_id: '111', trigger_rule: 'always', can_edit: true };
// A regex rule so the locked row also renders the pattern input.
const THEIRS = { id: 'b-theirs', channel_type: 'discord', external_group_id: '222', trigger_rule: 'regex', trigger_pattern: '^deploy', can_edit: false };
// A server from before the field, and the desktop app's local server in older builds.
const LEGACY = { id: 'b-legacy', channel_type: 'discord', external_group_id: '333', trigger_rule: 'always' };

const LOCKED_TEXT = /Only an organization admin, or the person who added this route, can change or remove it/;

let routes = [];
vi.mock('../api', () => ({
  fetchChannelBindings: vi.fn(async () => routes),
  createChannelBinding: vi.fn(),
  updateChannelBinding: vi.fn(),
  deleteChannelBinding: vi.fn(async () => {}),
  fetchProjects: vi.fn(async () => []),
}));

import { deleteChannelBinding } from '../api';
import ChannelBindings from './ChannelBindings';

function rowOf(chatId) {
  return screen.getByText(chatId).closest('tr');
}

describe('ChannelBindings — rows the caller may not change', () => {
  beforeEach(() => { deleteChannelBinding.mockClear(); });

  it('locks a row the server marks can_edit: false and keeps the caller\'s own row editable', async () => {
    routes = [MINE, THEIRS];
    const user = userEvent.setup();
    render(<ChannelBindings channelType="discord" />);
    await screen.findByText('222');

    const theirs = within(rowOf('222'));
    expect(theirs.getAllByRole('textbox')).toHaveLength(3);
    for (const box of theirs.getAllByRole('textbox')) expect(box).toBeDisabled();
    expect(theirs.getByRole('button', { name: 'Remove route' })).toHaveAttribute('aria-disabled', 'true');
    for (const box of theirs.getAllByRole('combobox')) expect(box).toHaveAttribute('data-disabled');

    const mine = within(rowOf('111'));
    expect(mine.getByRole('textbox', { name: 'Label' })).toBeEnabled();
    await user.click(mine.getByRole('button', { name: 'Remove route' }));
    expect(deleteChannelBinding).toHaveBeenCalledWith('b-mine');
  });

  it('explains the lock on the remove button', async () => {
    routes = [THEIRS];
    const user = userEvent.setup();
    render(<ChannelBindings channelType="discord" />);
    await screen.findByText('222');

    const remove = within(rowOf('222')).getByRole('button', { name: 'Remove route' });
    expect(remove).toHaveAttribute('aria-description', expect.stringMatching(LOCKED_TEXT));
    await user.hover(remove.parentElement);
    expect(await screen.findByText(LOCKED_TEXT)).toBeInTheDocument();
  });

  it('leaves rows editable when the server sends no can_edit', async () => {
    routes = [LEGACY];
    const user = userEvent.setup();
    render(<ChannelBindings channelType="discord" />);
    await screen.findByText('333');

    const row = within(rowOf('333'));
    expect(row.getByRole('textbox', { name: 'Label' })).toBeEnabled();
    await user.click(row.getByRole('button', { name: 'Remove route' }));
    expect(deleteChannelBinding).toHaveBeenCalledWith('b-legacy');
  });
});
