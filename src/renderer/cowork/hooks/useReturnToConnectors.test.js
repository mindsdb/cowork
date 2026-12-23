import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { connectEmail, returnToChat, useReturnToConnectors } from './useReturnToConnectors';
import { clearForm, getForm, moveForm, patchForm, setForm } from '../components/datavault/formStore';

const flush = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
const known = { known: ['github-github-1'] };
const connectForm = (id, extra = {}) => setForm(id, { form_id: 'f1', title: 'Connect Gmail', _return_to_connectors: known, ...extra });

beforeEach(() => {
  for (const id of ['tmp-connect-1', 'conv-1', 'conv-2']) clearForm(id);
});

describe('back to Connectors after a connect started there (ENG-5106)', () => {
  it('returns once the open connect task succeeds, and clears its form', async () => {
    const onReturn = vi.fn();
    connectForm('tmp-connect-1');
    renderHook(() => useReturnToConnectors({ route: 'task', taskId: 'tmp-connect-1', onReturn }));
    await flush();
    expect(onReturn).not.toHaveBeenCalled();
    act(() => { patchForm('tmp-connect-1', { form_id: 'f1', _is_success: true }); });
    expect(onReturn).toHaveBeenCalledWith(known);
    expect(getForm('tmp-connect-1')).toBeNull();
  });

  it("follows the task to the server's id", async () => {
    const onReturn = vi.fn();
    connectForm('tmp-connect-1');
    const view = renderHook((props) => useReturnToConnectors(props), {
      initialProps: { route: 'task', taskId: 'tmp-connect-1', onReturn },
    });
    act(() => {
      moveForm('tmp-connect-1', 'conv-1');
      patchForm('conv-1', { form_id: 'f1', _is_success: true });
    });
    view.rerender({ route: 'task', taskId: 'conv-1', onReturn });
    await flush();
    expect(onReturn).toHaveBeenCalledWith(known);
  });

  it('does not jump away later once the person left before it succeeded', async () => {
    const onReturn = vi.fn();
    connectForm('conv-1');
    const view = renderHook((props) => useReturnToConnectors(props), {
      initialProps: { route: 'task', taskId: 'conv-1', onReturn },
    });
    view.rerender({ route: 'home', taskId: 'conv-1', onReturn });
    act(() => { patchForm('conv-1', { form_id: 'f1', _is_success: true }); });
    view.rerender({ route: 'task', taskId: 'conv-1', onReturn });
    await flush();
    expect(onReturn).not.toHaveBeenCalled();
    expect(getForm('conv-1')?._is_success).toBe(true);
  });

  it('leaves a connect started in a chat where it is', async () => {
    const onReturn = vi.fn();
    setForm('conv-2', { form_id: 'f2', title: 'Connect Gmail' });
    renderHook(() => useReturnToConnectors({ route: 'task', taskId: 'conv-2', onReturn }));
    act(() => { patchForm('conv-2', { form_id: 'f2', _is_success: true }); });
    await flush();
    expect(onReturn).not.toHaveBeenCalled();
  });
});

describe('back to Connectors from a chat that makes the connection itself', () => {
  const target = { known: [], factory: { route: 'task', taskId: 'conv-1' } };
  const chatTarget = (id) => (id === 'conv-1' ? target : null);

  it("returns once that chat's own form succeeds, and not from another chat's", async () => {
    const onReturn = vi.fn();
    setForm('conv-1', { form_id: 'f1', title: 'Connect Acme' });
    setForm('conv-2', { form_id: 'f2', title: 'Connect Gmail' });
    const view = renderHook((props) => useReturnToConnectors(props), {
      initialProps: { route: 'task', taskId: 'conv-2', onReturn, chatTarget },
    });
    act(() => { patchForm('conv-2', { form_id: 'f2', _is_success: true }); });
    await flush();
    expect(onReturn).not.toHaveBeenCalled();
    view.rerender({ route: 'task', taskId: 'conv-1', onReturn, chatTarget });
    act(() => { patchForm('conv-1', { form_id: 'f1', _is_success: true }); });
    await flush();
    expect(onReturn).toHaveBeenCalledExactlyOnceWith(target);
    expect(getForm('conv-1')).toBeNull();
  });

  it('says which task the person moved to, and null for another page', () => {
    const onLeave = vi.fn();
    const props = { route: 'task', taskId: 'conv-1', onReturn: vi.fn(), onLeave };
    const view = renderHook((next) => useReturnToConnectors(next), { initialProps: props });
    expect(onLeave).not.toHaveBeenCalled();
    view.rerender({ ...props, taskId: 'conv-2' });
    expect(onLeave).toHaveBeenLastCalledWith('conv-1', 'conv-2');
    view.rerender({ ...props, taskId: 'conv-2', route: 'home' });
    expect(onLeave).toHaveBeenLastCalledWith('conv-2', null);
  });
});

describe('back to the chat a connect started from', () => {
  it('opens the chat only once the connections are fetched, so its step sees the new one', async () => {
    const order = [];
    let finish;
    const refresh = vi.fn(() => new Promise((resolve) => { finish = () => { order.push('fetched'); resolve(); }; }));
    const open = vi.fn((chat) => order.push(`open ${chat}`));
    const done = returnToChat('conv-1', { refresh, open });
    await flush();
    expect(open).not.toHaveBeenCalled();
    finish();
    await done;
    expect(order).toEqual(['fetched', 'open conv-1']);
  });

  it('leaves someone who moved elsewhere during the fetch where they went', async () => {
    let here = true;
    let finish;
    const refresh = () => new Promise((resolve) => { finish = resolve; });
    const open = vi.fn();
    const done = returnToChat('conv-1', { refresh, open, isCurrent: () => here });
    await flush();
    here = false;
    finish();
    await done;
    expect(open).not.toHaveBeenCalled();
  });

  it('still opens the chat when the fetch fails', async () => {
    const open = vi.fn();
    await returnToChat('conv-1', { refresh: () => Promise.reject(new Error('offline')), open });
    expect(open).toHaveBeenCalledWith('conv-1');
  });
});

describe('an email step clicked with no email connected', () => {
  const gmail = { engine: 'gmail', name: 'gmail' };

  it('reads the connections first, and goes ahead without connecting when one is there', async () => {
    const setConnections = vi.fn();
    const openConnect = vi.fn();
    await expect(connectEmail({ fetchConnections: async () => [gmail], setConnections, openConnect })).resolves.toBe(true);
    expect(setConnections).toHaveBeenCalledWith([gmail]);
    expect(openConnect).not.toHaveBeenCalled();
  });

  it('opens the connect when there is still none, or the read fails', async () => {
    const setConnections = vi.fn();
    const openConnect = vi.fn();
    const other = { engine: 'gmail', name: 'team', shared: true, managed: true };
    await expect(connectEmail({ fetchConnections: async () => [other], setConnections, openConnect })).resolves.toBe(false);
    expect(setConnections).toHaveBeenCalledWith([other]);
    await expect(connectEmail({ fetchConnections: () => Promise.reject(new Error('offline')), setConnections, openConnect })).resolves.toBe(false);
    expect(setConnections).toHaveBeenCalledTimes(1);
    expect(openConnect).toHaveBeenCalledTimes(2);
  });

  it('asks to connect when the read is too slow, and drops a late answer', async () => {
    vi.useFakeTimers();
    try {
      const setConnections = vi.fn();
      const openConnect = vi.fn();
      const never = () => new Promise(() => {});
      const done = connectEmail({ fetchConnections: never, setConnections, openConnect, timeoutMs: 8000 });
      await vi.advanceTimersByTimeAsync(7999);
      expect(openConnect).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await expect(done).resolves.toBe(false);
      expect(openConnect).toHaveBeenCalledTimes(1);
      expect(setConnections).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens nothing once the person left the chat, and still says when one is connected', async () => {
    const openConnect = vi.fn();
    const left = () => false;
    await expect(connectEmail({ fetchConnections: async () => [], setConnections: vi.fn(), openConnect, isCurrent: left })).resolves.toBe(false);
    expect(openConnect).not.toHaveBeenCalled();
    await expect(connectEmail({ fetchConnections: async () => [gmail], setConnections: vi.fn(), openConnect, isCurrent: left })).resolves.toBe(true);
  });

  it('stays busy until the connect has opened, and hands it the same check', async () => {
    let opened;
    const isCurrent = vi.fn(() => true);
    const openConnect = vi.fn(() => new Promise((resolve) => { opened = resolve; }));
    let settled = false;
    const done = connectEmail({ fetchConnections: async () => [], setConnections: vi.fn(), openConnect, isCurrent })
      .then((v) => { settled = true; return v; });
    await vi.waitFor(() => expect(openConnect).toHaveBeenCalledWith({ isCurrent }));
    await Promise.resolve();
    expect(settled).toBe(false);
    opened();
    await expect(done).resolves.toBe(false);
  });

  it('stops waiting for a connect whose setup hangs, after the same limit', async () => {
    vi.useFakeTimers();
    try {
      const openConnect = vi.fn(() => new Promise(() => {}));
      let settled = false;
      const done = connectEmail({ fetchConnections: async () => [], setConnections: vi.fn(), openConnect, timeoutMs: 8000 })
        .then((v) => { settled = true; return v; });
      await vi.advanceTimersByTimeAsync(7999);
      expect(openConnect).toHaveBeenCalledTimes(1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(done).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
