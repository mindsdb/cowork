// The others' carets on their own; where they stand on a page is e2e/doc-canvas.spec.ts's.
import { useRef } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';

vi.mock('../../api', async (original) => ({ ...(await original()), fetchMindsHubPeopleByIds: vi.fn() }));

import { fetchMindsHubPeopleByIds } from '../../api';
import Cursors, { colourOf } from './Cursors';
import { createPresence } from './coedit/presence';

const doc = { tabs: [{ id: 't', blocks: [{ id: 'a', type: 'paragraph', text: 'one two' }] }] };
const person = (id, more = {}) => ({ id, userId: `user-${id}`, cursor: { rev: 1, block: 'a', field: 'text', anchor: 0, head: 0 }, locked: [], ...more });

function Page({ presence }) {
  const root = useRef(null);
  return (
    <>
      <div ref={root}><div data-block-id="a"><p data-doc-leaf="text" data-block="a">one two</p></div></div>
      <Cursors rootRef={root} blocks={doc.tabs[0].blocks} presence={presence} />
    </>
  );
}

function setup() {
  const send = vi.fn(() => true);
  const presence = createPresence({ doc: () => doc, rev: () => 1, send });
  return { ...render(<Page presence={presence} />), presence, send };
}
const names = (container) => [...container.querySelectorAll('.doc-cursors__name')].map((n) => n.textContent);

beforeEach(() => { fetchMindsHubPeopleByIds.mockReset(); });

it('names people by the server\'s name, else by the directory\'s, and nobody while it is asked', async () => {
  let answer;
  fetchMindsHubPeopleByIds.mockReturnValue(new Promise((done) => { answer = done; }));
  const { container, presence } = setup();
  act(() => presence.hear([person('1', { name: 'Ann Lee' }), person('2'), person('3')]));
  expect(names(container)).toEqual(['Ann Lee']);
  expect(container.querySelectorAll('.doc-cursors__caret')).toHaveLength(3);
  await waitFor(() => expect(fetchMindsHubPeopleByIds).toHaveBeenCalledWith(['user-2', 'user-3']));
  await act(async () => answer({ reachable: true, people: [{ id: 'user-2', name: 'Bob Ray' }] }));
  expect(names(container)).toEqual(['Ann Lee', 'Bob Ray', 'Unknown person']);
});

it('draws nobody who has no caret here, and none once they are gone', () => {
  const { container, presence } = setup();
  act(() => presence.hear([person('1', { name: 'Ann', cursor: null }), person('2', { name: 'Bob' })]));
  expect(names(container)).toEqual(['Bob']);
  act(() => presence.hear([]));
  expect(container.querySelector('.doc-cursors').childElementCount).toBe(0);
});

it('shows the name anew when the person moves, not when only the page does', () => {
  const { container, presence } = setup();
  const name = () => container.querySelector('.doc-cursors__name');
  const caret = (head) => ({ rev: 1, block: 'a', field: 'text', anchor: head, head });
  act(() => presence.hear([person('1', { name: 'Ann', cursor: caret(1) })]));
  const first = name();
  const layer = container.querySelector('.doc-cursors');
  layer.getBoundingClientRect = () => ({ left: 0, top: 50 });
  act(() => presence.hear([person('1', { name: 'Ann', cursor: caret(1) })]));
  expect(name()).toBe(first);
  act(() => presence.hear([person('1', { name: 'Ann', cursor: caret(2) })]));
  expect(name()).not.toBe(first);
});

it('tells the others this page has no caret when it goes', () => {
  const { unmount, presence, send } = setup();
  presence.show({ block: 'a', field: 'text', anchor: 1, head: 1, text: 'one two' });
  vi.useFakeTimers();
  try {
    unmount();
    vi.runAllTimers();
  } finally {
    vi.useRealTimers();
  }
  expect(presence.people()).toEqual([]);
  expect(send).toHaveBeenCalledTimes(1);
});

it('gives a person the same colour every time', () => {
  expect(colourOf('user-1')).toBe(colourOf('user-1'));
  expect(new Set(Array.from({ length: 50 }, (_, i) => colourOf(`user-${i}`)))).toEqual(new Set([0, 1, 2, 3, 4, 5, 6, 7]));
});
