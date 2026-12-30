import { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { Modal } from '../../components/ui/Modal';
import { FactoryProjectSwitcher, type FactoryProjectSwitcherProps } from './FactoryProjectSwitcher';

const openSettingsOf = vi.hoisted(() => ({ current: null as null | ((projectId: string) => void) }));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({
  useOpenFactoryProjectSettingsIfMounted: () => openSettingsOf.current,
}));

const PROJECTS = [{ id: 'p1', name: 'general' }, { id: 'p2', name: 'auth' }];

function switcher(props: Partial<FactoryProjectSwitcherProps> = {}) {
  const all: FactoryProjectSwitcherProps = {
    projects: PROJECTS, projectId: 'p1', needs: new Map(), onPick: vi.fn(), ...props,
  };
  render(<FactoryProjectSwitcher {...all} />);
  return all;
}

beforeEach(() => { openSettingsOf.current = null; });

describe("the side bar's project switcher", () => {
  it('names the open project at a glance', () => {
    switcher();
    const trigger = screen.getByRole('button', { name: 'Project: general. Switch project' });
    expect(trigger).toHaveTextContent('general');
    expect(trigger.querySelector('[data-factory-project-elsewhere]')).toBeNull();
  });

  it('lists the projects with the open one marked, and a pick of another switches to it', async () => {
    const user = userEvent.setup();
    const props = switcher();
    await user.click(screen.getByRole('button', { name: /^Project: general/ }));
    const open = screen.getByRole('menuitem', { name: /general/ });
    expect(open).toHaveAttribute('aria-current', 'true');
    expect(open).toHaveAttribute('aria-disabled', 'true');
    await user.click(screen.getByRole('menuitem', { name: /auth/ }));
    expect(props.onPick).toHaveBeenCalledExactlyOnceWith('p2');
  });

  it("shows what needs the user in another project, on its row and on the switcher, never for the open one", async () => {
    const user = userEvent.setup();
    switcher({ needs: new Map([['p1', 4], ['p2', 2]]) });
    const trigger = screen.getByRole('button', { name: 'Project: general. 2 asks wait in other projects. Switch project' });
    expect(trigger.querySelector('[data-factory-project-elsewhere]')).not.toBeNull();
    await user.click(trigger);
    expect(screen.getByLabelText('2 asks need you')).toBeVisible();
    expect(screen.queryByLabelText('4 asks need you')).toBeNull();
  });

  it("opens the open project's settings in one click from the menu, which offers no other Settings", async () => {
    const user = userEvent.setup();
    const openProjectSettings = vi.fn();
    openSettingsOf.current = openProjectSettings;
    switcher();
    await user.click(screen.getByRole('button', { name: /^Project: general/ }));
    expect(screen.queryByRole('menuitem', { name: 'Settings' })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: 'Project settings' }));
    expect(openProjectSettings).toHaveBeenCalledExactlyOnceWith('p1');
  });

  it('leaves the focus in Project settings that open before the menu has closed, and takes it back from the menu otherwise', async () => {
    /* As in a browser, the popup closes a frame after the pick (setup-renderer.ts turns that wait off). */
    const flags = globalThis as { BASE_UI_ANIMATIONS_DISABLED?: boolean };
    flags.BASE_UI_ANIMATIONS_DISABLED = false;
    onTestFinished(() => { flags.BASE_UI_ANIMATIONS_DISABLED = true; });
    const user = userEvent.setup();
    const takeFocus = (field: HTMLInputElement | null) => field?.focus();
    function Window() {
      const [open, setOpen] = useState(false);
      openSettingsOf.current = () => setOpen(true);
      return <>
        <FactoryProjectSwitcher projects={PROJECTS} projectId="p1" needs={new Map()} onPick={vi.fn()} />
        <Modal open={open} onClose={() => setOpen(false)} ariaLabel="Project settings"><input aria-label="Project name" ref={takeFocus} /></Modal>
      </>;
    }
    render(<Window />);
    const trigger = screen.getByRole('button', { name: /^Project: general/ });
    await user.click(trigger);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(trigger).toHaveFocus());
    await user.click(trigger);
    await user.click(screen.getByRole('menuitem', { name: 'Project settings' }));
    await waitFor(() => expect(screen.queryByRole('menu', { hidden: true })).toBeNull());
    await user.keyboard('auth');
    expect(screen.getByRole('textbox', { name: 'Project name' })).toHaveValue('auth');
  });

  it('leaves Project settings out where no settings provider is mounted, and while no project is open', async () => {
    const user = userEvent.setup();
    switcher();
    await user.click(screen.getByRole('button', { name: /^Project: general/ }));
    expect(screen.queryByRole('menuitem', { name: /settings$/i })).toBeNull();
    expect(screen.queryByRole('separator')).toBeNull();
  });

  it('says No project while none is open, and offers every project', async () => {
    const user = userEvent.setup();
    openSettingsOf.current = vi.fn();
    switcher({ projectId: null });
    await user.click(screen.getByRole('button', { name: 'Project: No project. Switch project' }));
    expect(screen.getByRole('menuitem', { name: /general/ })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('menuitem', { name: /auth/ })).toBeVisible();
    expect(screen.getAllByRole('menuitem')).toHaveLength(2);
  });
});
