import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

// A phone's browser renders MobileShell instead of the sidebar, so Code mode
// needs its own row in the drawer. The native mobile app and a self-hosted
// build show none.
const state = vi.hoisted(() => ({ isMobileShell: false, platformUi: true }));
vi.mock('../../platform/host', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    host: {
      ...actual.host,
      isWeb: true,
      openExternal: vi.fn(),
      get isMobileShell() { return state.isMobileShell; },
    },
  };
});
vi.mock('../../lib/deployment', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, get PLATFORM_UI() { return state.platformUi; } };
});
const analytics = vi.hoisted(() => ({
  trackDesktopOfferShown: vi.fn(),
  trackDesktopOfferDownloadClicked: vi.fn(),
}));
vi.mock('../lib/analytics', () => analytics);

import MobileShell from './MobileShell';
import { isTextEntry } from '../lib/isTextEntry';

const baseProps = { route: 'home', tasks: [], projects: [], scheduled: [], artifacts: [] };

function codeRow() {
  return screen.queryByRole('button', { name: 'Code' });
}

beforeEach(() => {
  state.isMobileShell = false;
  state.platformUi = true;
  vi.clearAllMocks();
});

describe('MobileShell — Code mode in a phone browser', () => {
  it('lists Code in the drawer, and choosing it opens the offer over the open drawer', () => {
    render(<MobileShell {...baseProps}>content</MobileShell>);
    fireEvent.click(screen.getByRole('button', { name: /open menu/i }));
    fireEvent.click(codeRow());

    const dialog = screen.getByRole('dialog', { name: 'Code mode runs in the Desktop app' });
    expect(within(dialog).getByRole('button', { name: 'Download the Desktop app' })).toBeInTheDocument();
    expect(analytics.trackDesktopOfferShown).toHaveBeenCalledWith({ feature: 'code_mode', entry: 'mobile_drawer' });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Not now' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    // Closing the offer leaves the person in the drawer they opened it from.
    expect(document.querySelector('.mshell__drawer')).toHaveClass('is-open');
  });

  it('closes the drawer on Escape when no offer is open', () => {
    render(<MobileShell {...baseProps}>content</MobileShell>);
    fireEvent.click(screen.getByRole('button', { name: /open menu/i }));
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(document.querySelector('.mshell__drawer')).not.toHaveClass('is-open');
  });

  it('closes only the offer on Escape, and keeps the drawer open', () => {
    render(<MobileShell {...baseProps}>content</MobileShell>);
    fireEvent.click(screen.getByRole('button', { name: /open menu/i }));
    fireEvent.click(codeRow());
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.keyDown(document.activeElement, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('.mshell__drawer')).toHaveClass('is-open');
  });

  it('shows no Code row inside the mobile app', () => {
    state.isMobileShell = true;
    render(<MobileShell {...baseProps}>content</MobileShell>);
    fireEvent.click(screen.getByRole('button', { name: /open menu/i }));
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
    expect(codeRow()).toBeNull();
  });

  it('shows no Code row in a self-hosted build', () => {
    state.platformUi = false;
    render(<MobileShell {...baseProps}>content</MobileShell>);
    fireEvent.click(screen.getByRole('button', { name: /open menu/i }));
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
    expect(codeRow()).toBeNull();
  });
});

it('shows no "Desktop" pill on the Code row (ENG-4923)', () => {
  render(<MobileShell {...baseProps}>content</MobileShell>);
  fireEvent.click(screen.getByRole('button', { name: /open menu/i }));
  expect(codeRow()).not.toBeNull();
  expect(codeRow()).not.toHaveTextContent('Desktop');
});

describe('the round button (ENG-4923)', () => {
  const call = { label: 'Call Anton', onClick: vi.fn() };

  it('keeps Voice in the Home header and creation inside the drawer', () => {
    const onNewProject = vi.fn();
    render(<MobileShell {...baseProps} callShortcut={call} callPays onNewProject={onNewProject}>content</MobileShell>);
    expect(within(screen.getByRole('banner')).getByRole('button', { name: 'Call Anton' })).not.toHaveTextContent('Call Anton');
    expect(document.querySelector('.mshell__fab')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /open menu/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    fireEvent.click(screen.getByRole('button', { name: 'New project' }));
    expect(onNewProject).toHaveBeenCalledOnce();
  });

  it('starts a voice call when the wallet can pay for one, and the top bar drops its own', () => {
    render(<MobileShell {...baseProps} route="projects" callShortcut={call} callPays>content</MobileShell>);
    const buttons = screen.getAllByRole('button', { name: 'Call Anton' });
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveClass('mshell__fab--call');
    fireEvent.click(buttons[0]);
    expect(call.onClick).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: /create/i })).toBeNull();
  });

  it('keeps Voice in the project detail header before, during, and after editing', () => {
    render(
      <MobileShell {...baseProps} route="projects" selectedProject={{ name: 'General' }} callShortcut={call} callPays>
        <textarea aria-label="Message" />
      </MobileShell>,
    );
    const header = within(screen.getByRole('banner'));
    const field = screen.getByRole('textbox');
    const voice = header.getByRole('button', { name: call.label });
    act(() => field.focus());
    expect(header.getByRole('button', { name: call.label })).toBe(voice);
    act(() => field.blur());
    expect(header.getByRole('button', { name: call.label })).toBe(voice);
    expect(document.querySelector('.mshell__fab')).toBeNull();
  });

  // ENG-5288: with the keyboard up, the button sat on the composer's Send.
  it('tucks away while a text field has focus, with the call in the top bar meanwhile', () => {
    render(
      <MobileShell {...baseProps} route="projects" callShortcut={call} callPays>
        <textarea aria-label="Message" />
      </MobileShell>,
    );
    const box = screen.getByRole('textbox', { name: 'Message' });

    act(() => box.focus());
    expect(document.querySelector('.mshell__fab')).toBeNull();
    expect(screen.getByRole('button', { name: 'Call Anton' })).toHaveClass('mshell__call');

    act(() => box.blur());
    expect(screen.getByRole('button', { name: 'Call Anton' })).toHaveClass('mshell__fab--call');
  });

  it('tucks away the New task button while typing too', () => {
    render(<MobileShell {...baseProps} route="projects"><input aria-label="Search" /></MobileShell>);
    expect(document.querySelector('.mshell__fab')).not.toBeNull();
    act(() => screen.getByRole('textbox', { name: 'Search' }).focus());
    expect(document.querySelector('.mshell__fab')).toBeNull();
  });

  it('stays New task without credits for voice', () => {
    render(<MobileShell {...baseProps} route="projects" callShortcut={call}>content</MobileShell>);
    expect(screen.getByRole('button', { name: 'Call Anton' })).not.toHaveClass('mshell__fab--call');
    expect(document.querySelector('.mshell__fab')).not.toBeNull();
    expect(document.querySelector('.mshell__fab--call')).toBeNull();
  });
});


describe('isTextEntry', () => {
  const el = (html) => { const host = document.createElement('div'); host.innerHTML = html; return host.firstElementChild; };
  it('is a field that brings up the keyboard', () => {
    expect(isTextEntry(el('<textarea></textarea>'))).toBe(true);
    expect(isTextEntry(el('<input>'))).toBe(true);
    expect(isTextEntry(el('<input type="search">'))).toBe(true);
  });
  it('is not a button, a checkbox, a read-only field or nothing', () => {
    expect(isTextEntry(el('<input type="checkbox">'))).toBe(false);
    expect(isTextEntry(el('<input type="submit">'))).toBe(false);
    expect(isTextEntry(el('<textarea readonly></textarea>'))).toBe(false);
    expect(isTextEntry(el('<button>Go</button>'))).toBe(false);
    expect(isTextEntry(null)).toBe(false);
    expect(isTextEntry(document.body)).toBe(false);
  });
});
