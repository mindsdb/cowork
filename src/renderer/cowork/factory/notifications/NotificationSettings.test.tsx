import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { FactoryNotificationPreferenceState } from '../../../../shared/factory-notification-bridge';
import { NotificationSettings } from './NotificationSettings';

vi.mock('../../../platform/host', () => ({ host: { factoryNotifications: null } }));

const defaults: FactoryNotificationPreferenceState = {
  scope: 'first', values: { asks: true, failures: true, notes: true, parts: true, badge: true },
};

function bridge() {
  return {
    readPreferences: vi.fn(async () => defaults),
    setPreference: vi.fn(async (scope: string, key: keyof typeof defaults.values, enabled: boolean) => ({
      scope, values: { ...defaults.values, [key]: enabled },
    })),
  };
}

describe('Settings › Factory › Notifications', () => {
  it('shows five labeled switches in order and preserves keyboard focus and independent choices on save', async () => {
    const service = bridge();
    const user = userEvent.setup();
    render(<NotificationSettings bridge={service} />);
    const switches = await screen.findAllByRole('switch');
    expect(switches.map(control => control.getAttribute('aria-label'))).toEqual([
      'An agent needs you', 'Something fails', 'An agent answers your notes', 'A part is done', 'Show how many asks wait on you',
    ]);
    const descriptions = [
      'It asks you something, waits on your approval, or its plan is ready.',
      'An agent stops on an error, or CI fails on a work item’s PR.',
      'After you send notes from a Library page.',
      'When Build splits the work into parts.',
      'Rule cards don’t count, since they block nothing.',
    ];
    switches.forEach((control, index) => {
      expect(control).toBeChecked();
      expect(control).toHaveAccessibleDescription(descriptions[index]);
    });
    expect(within(screen.getByRole('group', { name: 'Notify me when' })).getAllByRole('switch')).toHaveLength(4);
    expect(within(screen.getByRole('group', { name: 'Dock icon' })).getByRole('switch')).toBe(switches[4]);
    switches[1].focus();
    await user.keyboard(' ');
    expect(service.setPreference).toHaveBeenCalledWith('first', 'failures', false);
    expect(switches[1]).not.toBeChecked();
    expect(switches[1]).toHaveFocus();
    expect(switches[4]).toBeChecked();
  });

  it('offers a retry after a failed read, and keeps the last saved value when a write fails', async () => {
    const service = bridge();
    const user = userEvent.setup();
    service.readPreferences.mockRejectedValueOnce(new Error('unavailable'));
    render(<NotificationSettings bridge={service} />);
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn’t load notification settings.");
    expect(screen.queryByRole('switch')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    const control = await screen.findByRole('switch', { name: 'Something fails' });
    service.setPreference.mockRejectedValueOnce(new Error('cannot write'));
    await user.click(control);
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn’t save that change.");
    expect(control).toBeChecked();
    await user.click(control);
    expect(control).not.toBeChecked();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ignores a late save from the account that closed', async () => {
    const service = bridge();
    const user = userEvent.setup();
    let finish!: (state: FactoryNotificationPreferenceState) => void;
    service.setPreference.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const view = render(<NotificationSettings bridge={service} accountKey="first" />);
    await user.click(await screen.findByRole('switch', { name: 'An agent needs you' }));
    const second = { scope: 'second', values: { ...defaults.values, badge: false } };
    service.readPreferences.mockResolvedValue(second);
    view.rerender(<NotificationSettings bridge={service} accountKey="second" />);
    expect(await screen.findByRole('switch', { name: 'Show how many asks wait on you' })).not.toBeChecked();
    await act(async () => finish({ scope: 'first', values: { ...defaults.values, asks: false } }));
    expect(screen.getByRole('switch', { name: 'An agent needs you' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Show how many asks wait on you' })).not.toBeChecked();
  });
});
