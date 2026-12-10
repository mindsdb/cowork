// A database connection saved in the person's cloud carries the Cloud label
// on the desktop's Connectors page (ENG-4938); a local one doesn't.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import ConnectionCard from './ConnectionCard';
import { markCloud } from '../../lib/cloudItems';
import { toDatasourceRows } from '../../lib/datasourceConnectionRows';

const [row] = toDatasourceRows([{ id: 3, connector_id: 'postgres', name: 'Warehouse', status: 'verified', revision: 1 }]);

describe('ConnectionCard cloud label', () => {
  it('labels a cloud connection', () => {
    render(<ConnectionCard connection={markCloud(row)} onDelete={vi.fn()} />);
    expect(screen.getByText('Cloud')).toBeInTheDocument();
  });

  it('leaves a local one unlabelled', () => {
    render(<ConnectionCard connection={row} onDelete={vi.fn()} />);
    expect(screen.queryByText('Cloud')).toBeNull();
  });
});
