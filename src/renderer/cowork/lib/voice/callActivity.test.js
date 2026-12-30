import { describe, expect, it } from 'vitest';
import { callActivity, describeCallActivity } from './callActivity';

const task = {
  id: 't1',
  title: 'Hotels',
  messages: [
    { role: 'user', content: 'Book a hotel' },
    {
      role: '_streaming',
      currentThought: 'Comparing prices',
      steps: [
        { label: 'Searched hotels in SF', status: 'done' },
        { label: 'Opening booking.com', status: 'in_progress' },
        { badge: '', label: '' },
      ],
    },
  ],
};

describe('callActivity (ENG-5766)', () => {
  it('is null with nothing running', () => {
    expect(callActivity({ works: [], tasks: [task] })).toBeNull();
    expect(describeCallActivity({ works: [], tasks: [task] })).toBe('');
  });

  it("shows the running step of the call's latest work", () => {
    const works = [{ request: 'Older', taskId: null }, { request: 'Book a hotel in SF', taskId: 't1' }];
    expect(callActivity({ works, tasks: [task] })).toEqual({ step: 'Opening booking.com', request: 'Book a hotel in SF', count: 2 });
  });

  it('has no step before the work has one', () => {
    expect(callActivity({ works: [{ request: 'New thing', taskId: null }], tasks: [] })).toEqual({ step: '', request: 'New thing', count: 1 });
  });

  it('describes each running request for a spoken update', () => {
    const said = describeCallActivity({ works: [{ request: 'Book a hotel in SF', taskId: 't1' }, { request: 'Email Ana', taskId: null }], tasks: [task] });
    expect(said).toBe([
      'Working on "Book a hotel in SF" in "Hotels". Steps so far: Searched hotels in SF; Opening booking.com (now). Thinking: Comparing prices',
      'Working on "Email Ana". Just starting.',
    ].join('\n'));
  });
});
