// The picture of a website link's example above Home's box on a phone.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import ArrivalExample from './ArrivalExample';
import { TASK_MODES, findArrival } from '../taskmodes/taskModes';

vi.mock('../../../lib/deployment', () => ({ PLATFORM_UI: true }));

const reports = TASK_MODES.find((m) => m.id === 'reports');
const CONSOLE = 'https://console.example.test';
const listOf = (entries) => vi.fn(async () => ({ ok: true, json: async () => ({ version: 1, sections: [], startHere: [], entries }) }));
const KPI = {
  id: 'track-monthly-kpis-across-departments', mode: 'visualization', title: 'Build a KPI dashboard',
  thumbnail: '/gallery-examples/thumbs/kpi.webp', example: { src: '/gallery-examples/kpi.html' },
};

afterEach(() => vi.unstubAllGlobals());

describe('ArrivalExample', () => {
  it('shows the example\'s picture once the list has loaded', async () => {
    vi.stubGlobal('fetch', listOf([KPI]));
    render(<ArrivalExample mode={reports} sample={findArrival('reports', 'dashboard').sample} consoleUrl={CONSOLE} />);
    const shown = await screen.findByTestId('arrival-example');
    expect(shown.querySelector('img')).toHaveAttribute('src', `${CONSOLE}/gallery-examples/thumbs/kpi.webp`);
  });

  it('shows nothing when the list has no such example', async () => {
    const fetched = listOf([KPI]);
    vi.stubGlobal('fetch', fetched);
    const { container } = render(<ArrivalExample mode={reports} sample={findArrival('reports', 'automate').sample} consoleUrl={CONSOLE} />);
    await waitFor(() => expect(fetched).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(container).toBeEmptyDOMElement();
  });
});
