import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const bridge = vi.hoisted(() => ({ action: vi.fn(), supports: true, mac: true }));
vi.mock('../../../platform/host', () => ({
  host: { isMac: () => bridge.mac, actOnLibraryAttachment: bridge.action, get supportsLibraryAttachmentActions() { return bridge.supports; } },
}));
import { ProjectFileCard } from './ProjectFileCard';

beforeEach(() => {
  bridge.supports = true;
  bridge.mac = true;
  bridge.action.mockReset().mockResolvedValue(null);
});

async function click(name: RegExp) {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
}

describe('ProjectFileCard', () => {
  it('sends only the page identity and the requested native action', async () => {
    render(<ProjectFileCard pageId="pg_report" name="report.pdf" />);
    expect(screen.getByText('report.pdf')).toBeInTheDocument();
    await click(/Open/);
    await click(/Show in Finder/);
    expect(bridge.action.mock.calls).toEqual([['pg_report', 'open'], ['pg_report', 'reveal']]);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('offers the same action as Show in folder off a Mac', async () => {
    bridge.mac = false;
    render(<ProjectFileCard pageId="pg_report" name="report.pdf" />);
    await click(/Show in folder/);
    expect(bridge.action.mock.calls).toEqual([['pg_report', 'reveal']]);
    expect(screen.queryByRole('button', { name: /Finder/ })).toBeNull();
  });

  it('distinguishes a missing file, unavailable project and OS failure', async () => {
    render(<ProjectFileCard pageId="pg_report" name="report.pdf" />);
    for (const [reason, message] of [
      ['actionFailed', /permissions and default app/i], ['fileMissing', /no longer/i],
      ['projectMissing', /find this file.s project/i], ['projectsLoadFailed', /load your projects/i],
    ] as const) {
      bridge.action.mockResolvedValueOnce(reason);
      await click(/Open/);
      expect(screen.getByRole('status')).toHaveTextContent(message);
    }
    await click(/Open/);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('shows only the last click result', async () => {
    let finish!: (result: string) => void;
    bridge.action.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    render(<ProjectFileCard pageId="pg_report" name="report.pdf" />);
    fireEvent.click(screen.getByRole('button', { name: /Open/ }));
    await click(/Show in Finder/);
    await act(async () => { finish('actionFailed'); });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('shows the filename without native actions when the shell lacks safe native actions', () => {
    bridge.supports = false;
    render(<ProjectFileCard pageId="pg_report" name="report.pdf" />);
    expect(screen.getByText('report.pdf')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
