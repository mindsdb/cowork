// The access pill on a database connection's card: who may use it, and for a
// connection shared with the caller, never who else it reaches.

import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../AccessTag', () => ({
  AccessTag: ({ choice, teamIds, userIds, kind }) => (
    <span data-testid="access" data-choice={choice} data-kind={kind} data-ids={[...teamIds, ...userIds].join(',')} />
  ),
}));

import ConnectionCard from './ConnectionCard';
import { toDatasourceRows, toSharedDatasourceRows } from '../../lib/datasourceConnectionRows';

const AUDIENCE = { org_allowed: false, allowed_team_ids: ['t1'], allowed_user_ids: ['u2'] };
const ROW = { id: 7, connector_id: 'postgres', name: 'Sales', status: 'verified', audience: AUDIENCE };

describe('the access pill', () => {
  it('names the teams and people on your own connection', () => {
    render(<ConnectionCard connection={toDatasourceRows([ROW])[0]} />);

    const tag = screen.getByTestId('access');
    expect(tag).toHaveAttribute('data-choice', 'specific');
    expect(tag).toHaveAttribute('data-kind', 'datasource');
    expect(tag).toHaveAttribute('data-ids', 't1,u2');
  });

  it('names nobody on a connection shared with you', () => {
    render(<ConnectionCard connection={toSharedDatasourceRows([ROW])[0]} />);

    const tag = screen.getByTestId('access');
    expect(tag).toHaveAttribute('data-choice', 'specific');
    expect(tag).toHaveAttribute('data-ids', '');
  });

  it('stands in for the Managed badge', () => {
    render(<ConnectionCard connection={toSharedDatasourceRows([ROW])[0]} />);

    expect(screen.queryByText('Managed')).toBeNull();
  });
});
