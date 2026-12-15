import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('../../api', () => ({ BASE: 'http://127.0.0.1:26866/api/v1', authFetch: api.authFetch }));

import type { FactoryWorkSettings } from '../../../../shared/factory-contract';
import { MalformedBody } from '../health/parseHelpers';
import { FactoryWorkPane } from './FactoryWorkPane';
import { parseWorkSettings } from './workSettings';

const URL = 'http://127.0.0.1:26866/api/v1/factory/branch-prefix';
const COORDINATOR_URL = 'http://127.0.0.1:26866/api/v1/factory/new-work-coordinator';
const SETTINGS_URL = 'http://127.0.0.1:26866/api/v1/factory/work-settings';
const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as unknown as Response;

/* Answers each GET with `read` and each PUT through `write`, and records the
   bodies the PUTs sent. */
function sidecar(read: () => Response, write: (prefix: string) => Response = (prefix) => json({ branch_prefix: prefix.replace(/^\/+|\/+$/g, '') })) {
  const puts: unknown[] = [];
  api.authFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/worktrees-folder') || url === SETTINGS_URL) return json({}, 404);
    if (url === COORDINATOR_URL) return json({ use_coordinator: true });
    if (url !== URL) throw new Error(`unexpected ${url}`);
    if (init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as { branch_prefix: string };
      puts.push(body);
      return write(body.branch_prefix);
    }
    return read();
  });
  return puts;
}

async function field() {
  return screen.findByRole('textbox', { name: 'Branch prefix' });
}

beforeEach(() => {
  api.authFetch.mockReset();
});

describe('Settings › Factory › Work', () => {
  it('shows the prefix the sidecar filled from the GitHub login, under Branches and agents', async () => {
    sidecar(() => json({ branch_prefix: 'jdoe' }));
    render(<FactoryWorkPane />);
    expect(await field()).toHaveValue('jdoe');
    expect(screen.getByRole('region', { name: 'Branches and agents' })).toBeInTheDocument();
    expect(screen.getByText('Each agent’s branch starts with this, then the ticket and the title.')).toBeInTheDocument();
  });

  it('shows an empty field for a prefix never filled, and saves nothing on a blur that changed nothing', async () => {
    const puts = sidecar(() => json({ branch_prefix: null }));
    render(<FactoryWorkPane />);
    const input = await field();
    expect(input).toHaveValue('');
    fireEvent.blur(input);
    expect(puts).toEqual([]);
  });

  it('saves a trimmed prefix with a PUT and shows the one the sidecar stored', async () => {
    const puts = sidecar(() => json({ branch_prefix: 'jdoe' }));
    render(<FactoryWorkPane />);
    const input = await field();
    fireEvent.change(input, { target: { value: '  jd/  ' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(input).toHaveValue('jd'));
    expect(puts).toEqual([{ branch_prefix: 'jd/' }]);
    expect(api.authFetch).toHaveBeenCalledWith(URL, expect.objectContaining({ method: 'PUT' }));
    expect(screen.getByRole('status')).toHaveTextContent('Saved');
  });

  it('shows Git’s refusal of a prefix and keeps what the user typed', async () => {
    const puts = sidecar(() => json({ branch_prefix: 'jdoe' }), () => json({ error: 'invalid_branch_prefix' }, 422));
    render(<FactoryWorkPane />);
    const input = await field();
    fireEvent.change(input, { target: { value: 'jd..x' } });
    fireEvent.blur(input);
    expect(await screen.findByRole('alert')).toHaveTextContent('Git can’t use this as a branch prefix.');
    expect(input).toHaveValue('jd..x');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(puts).toEqual([{ branch_prefix: 'jd..x' }]);
  });

  it('clears the prefix to "", which the sidecar never fills again', async () => {
    const puts = sidecar(() => json({ branch_prefix: 'jdoe' }));
    render(<FactoryWorkPane />);
    const input = await field();
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    await waitFor(() => expect(puts).toEqual([{ branch_prefix: '' }]));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved');
    expect(input).toHaveValue('');
  });

  it('says when a save failed', async () => {
    sidecar(() => json({ branch_prefix: 'jdoe' }), () => json({ detail: 'boom' }, 500));
    render(<FactoryWorkPane />);
    const input = await field();
    fireEvent.change(input, { target: { value: 'jd' } });
    fireEvent.blur(input);
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t save the branch prefix. Try again.');
  });

  it('keeps a newer edit typed while a save ran', async () => {
    let answer!: (response: Response) => void;
    const puts = sidecar(() => json({ branch_prefix: 'jdoe' }), () => new Promise<Response>(resolve => { answer = resolve; }) as unknown as Response);
    render(<FactoryWorkPane />);
    const input = await field();
    fireEvent.change(input, { target: { value: 'jd' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(puts).toEqual([{ branch_prefix: 'jd' }]));
    fireEvent.change(input, { target: { value: 'jd-new' } });
    await act(async () => { answer(json({ branch_prefix: 'jd' })); });
    expect(input).toHaveValue('jd-new');
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.blur(input);
    await waitFor(() => expect(puts).toEqual([{ branch_prefix: 'jd' }, { branch_prefix: 'jd-new' }]));
  });

  it('saves once more after the running save when a blur arrives during it', async () => {
    const answers: ((response: Response) => void)[] = [];
    const puts = sidecar(() => json({ branch_prefix: 'jdoe' }), () => new Promise<Response>(resolve => { answers.push(resolve); }) as unknown as Response);
    render(<FactoryWorkPane />);
    const input = await field();
    fireEvent.change(input, { target: { value: 'jd' } });
    fireEvent.blur(input);
    await waitFor(() => expect(puts).toEqual([{ branch_prefix: 'jd' }]));
    fireEvent.change(input, { target: { value: 'jd-new' } });
    fireEvent.blur(input);
    expect(puts).toHaveLength(1);
    await act(async () => { answers[0](json({ branch_prefix: 'jd' })); });
    await waitFor(() => expect(puts).toEqual([{ branch_prefix: 'jd' }, { branch_prefix: 'jd-new' }]));
    await act(async () => { answers[1](json({ branch_prefix: 'jd-new' })); });
    expect(input).toHaveValue('jd-new');
    expect(await screen.findByRole('status')).toBeInTheDocument();
  });

  it('saves nothing on a blur after a save stored what the field holds', async () => {
    const puts = sidecar(() => json({ branch_prefix: 'jdoe' }));
    render(<FactoryWorkPane />);
    const input = await field();
    fireEvent.change(input, { target: { value: 'jd' } });
    fireEvent.blur(input);
    await waitFor(() => expect(puts).toEqual([{ branch_prefix: 'jd' }]));
    await screen.findByRole('status');
    fireEvent.blur(input);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(puts).toHaveLength(1);
  });

  it('names the unavailable branch settings when the sidecar predates that route', async () => {
    sidecar(() => json({ detail: 'Not Found' }, 404));
    render(<FactoryWorkPane />);
    expect(await screen.findByRole('note')).toHaveTextContent('This version of Cowork doesn’t have branch prefix settings yet.');
    expect(screen.getByRole('region', { name: 'Work' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Branch prefix' })).toBeNull();
  });

  it('says when the read failed, and reads again on Try again', async () => {
    let answer = json({ detail: 'starting' }, 503);
    sidecar(() => answer);
    render(<FactoryWorkPane />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t read the branch prefix.');
    answer = json({ branch_prefix: 'jdoe' });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await field()).toHaveValue('jdoe');
  });
});

describe('Settings › Factory › Work › New work', () => {
  /* Answers the setting's GET with `stored` and each PUT through `write`,
     recording the PUT bodies; the branch prefix reads as filled. */
  function setting(stored: Response, write: (use: boolean) => Response = (use) => json({ use_coordinator: use })) {
    const puts: unknown[] = [];
    api.authFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/worktrees-folder') || url === SETTINGS_URL) return json({}, 404);
      if (url === URL) return json({ branch_prefix: 'jdoe' });
      if (url !== COORDINATOR_URL) throw new Error(`unexpected ${url}`);
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { use_coordinator: boolean };
        puts.push(body);
        return write(body.use_coordinator);
      }
      return stored;
    });
    return puts;
  }

  const toggle = () => screen.findByRole('switch', { name: 'Use a coordinator for new work' });

  it('shows the setting on when the sidecar stores nothing, under New work', async () => {
    setting(json({ use_coordinator: true }));
    render(<FactoryWorkPane />);
    expect(await toggle()).toBeChecked();
    expect(screen.getByRole('region', { name: 'New work' })).toBeInTheDocument();
    expect(await toggle()).toHaveAccessibleDescription('Start also starts the project’s coordinator, or resumes a stopped one, before Start work.');
  });

  it('saves a flip with a PUT and shows what the sidecar stored', async () => {
    const puts = setting(json({ use_coordinator: true }));
    render(<FactoryWorkPane />);
    fireEvent.click(await toggle());
    await waitFor(() => expect(puts).toEqual([{ use_coordinator: false }]));
    await waitFor(async () => expect(await toggle()).not.toBeChecked());
    expect(api.authFetch).toHaveBeenCalledWith(COORDINATOR_URL, expect.objectContaining({ method: 'PUT' }));
  });

  it('puts the switch back and says so when a save fails', async () => {
    setting(json({ use_coordinator: false }), () => json({ detail: 'nope' }, 500));
    render(<FactoryWorkPane />);
    fireEvent.click(await toggle());
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t save the coordinator setting. Try again.');
    expect(await toggle()).not.toBeChecked();
  });

  it('shows no row for a sidecar that predates the setting', async () => {
    setting(json({}, 404));
    render(<FactoryWorkPane />);
    await screen.findByRole('textbox', { name: 'Branch prefix' });
    expect(screen.queryByRole('switch', { name: 'Use a coordinator for new work' })).toBeNull();
  });

  it('says when the read failed, and reads again on Try again', async () => {
    let fail = true;
    api.authFetch.mockImplementation(async (url: string) => {
      if (url.endsWith('/worktrees-folder') || url === SETTINGS_URL) return json({}, 404);
      if (url === URL) return json({ branch_prefix: 'jdoe' });
      return fail ? json({}, 500) : json({ use_coordinator: true });
    });
    render(<FactoryWorkPane />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t read the coordinator setting.');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await toggle()).toBeChecked();
  });
});

describe('Settings › Factory › Work › How work runs', () => {
  /* Answers the settings' GET with `stored` and each PUT through `write`,
     recording the PUT bodies; the other settings read as set. */
  function settings(stored: Response, write: (body: FactoryWorkSettings) => Response = (body) => json(body)) {
    const puts: FactoryWorkSettings[] = [];
    api.authFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/worktrees-folder')) return json({}, 404);
      if (url === URL) return json({ branch_prefix: 'jdoe' });
      if (url === COORDINATOR_URL) return json({ use_coordinator: true });
      if (url !== SETTINGS_URL) throw new Error(`unexpected ${url}`);
      if (init?.method === 'PUT') {
        const body = parseWorkSettings(JSON.parse(String(init.body)));
        puts.push(body);
        return write(body);
      }
      return stored;
    });
    return puts;
  }

  const suggest = () => screen.findByRole('switch', { name: 'Suggest each agent’s picks' });
  const mode = (name: 'Manual' | 'Auto') => within(screen.getByRole('group', { name: 'Mode for new work items' })).getByRole('button', { name });

  it('shows the two settings as the sidecar stores them, under How work runs, with their lines', async () => {
    settings(json({ suggest_picks: true, new_work_item_mode: 'manual' }));
    render(<FactoryWorkPane />);
    expect(await suggest()).toBeChecked();
    expect(screen.getByRole('region', { name: 'How work runs' })).toBeInTheDocument();
    expect(await suggest()).toHaveAccessibleDescription('Each agent suggests the next agent’s harness, model and effort when it hands off, '
      + 'and its plan suggests the effort and Ultracode for the build. You can change any of them before you start.');
    expect(mode('Manual')).toHaveAttribute('aria-pressed', 'true');
    expect(mode('Auto')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('Manual waits on you at every ask. Auto starts each next agent on its suggested picks, approves the plans of '
      + 'Build, Debug and Review and signs off their work, and answers a question with the option its agent suggests. It waits on you for '
      + 'Start work’s draft, for what reaches other people, for an ask its rules don’t cover, and for a failure. Auto works only on '
      + 'MindsHub: it starts no agent on your own Claude or ChatGPT sign-in, and it answers nothing such an agent asks.')).toBeInTheDocument();
  });

  it('keeps the cards in order, New work last, each on Cowork’s own settings card, row and switch', async () => {
    settings(json({ suggest_picks: true, new_work_item_mode: 'manual' }));
    const read = api.authFetch.getMockImplementation()!;
    api.authFetch.mockImplementation(async (url: string, init?: RequestInit) =>
      url.endsWith('/worktrees-folder') ? json({ folder: null, default_folder: null }) : read(url, init));
    render(<FactoryWorkPane />);
    await suggest();
    await screen.findByRole('heading', { name: 'Worktrees' });
    const [title, ...cards] = screen.getAllByRole('heading', { level: 2 });
    expect([title, ...cards].map(heading => heading.textContent))
      .toEqual(['Work', 'Branches and agents', 'Worktrees', 'How work runs', 'Your default picks', 'New work']);
    expect(title).toHaveClass('text-[22px]', 'font-semibold');
    /* Every card is Cowork's SettingsGroup: the same heading and the same box
       as Branches and agents. */
    const branches = cards[0];
    expect(branches).toHaveClass('section-label');
    for (const card of cards) {
      expect(card.className).toBe(branches.className);
      expect(card.parentElement!.className).toBe(branches.parentElement!.className);
    }
    /* How work runs' rows and switch are Cowork's Section and Switch, as New
       work's are. Both switches are on. */
    const coordinator = await screen.findByRole('switch', { name: 'Use a coordinator for new work' });
    const cowork = coordinator.closest('.settings-section')!.className;
    expect((await suggest()).closest('.settings-section')!.className).toBe(cowork);
    expect(mode('Manual').closest('.settings-section')!.className).toBe(cowork);
    expect((await suggest()).className).toBe(coordinator.className);
  });

  it('saves a flip of the switch with both settings and shows what the sidecar stored', async () => {
    const puts = settings(json({ suggest_picks: true, new_work_item_mode: 'auto' }));
    render(<FactoryWorkPane />);
    fireEvent.click(await suggest());
    await waitFor(() => expect(puts).toEqual([{ suggest_picks: false, new_work_item_mode: 'auto' }]));
    await waitFor(async () => expect(await suggest()).not.toBeChecked());
    expect(api.authFetch).toHaveBeenCalledWith(SETTINGS_URL, expect.objectContaining({ method: 'PUT' }));
  });

  it('saves Auto for new work items with the switch as it shows', async () => {
    const puts = settings(json({ suggest_picks: false, new_work_item_mode: 'manual' }));
    render(<FactoryWorkPane />);
    await suggest();
    fireEvent.click(mode('Auto'));
    await waitFor(() => expect(puts).toEqual([{ suggest_picks: false, new_work_item_mode: 'auto' }]));
    await waitFor(() => expect(mode('Auto')).toHaveAttribute('aria-pressed', 'true'));
  });

  it('puts the mode back and says so on its row when a save fails', async () => {
    settings(json({ suggest_picks: true, new_work_item_mode: 'manual' }), () => json({ detail: 'window_proof_required' }, 403));
    render(<FactoryWorkPane />);
    await suggest();
    fireEvent.click(mode('Auto'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t save this setting. Try again.');
    expect(mode('Manual')).toHaveAttribute('aria-pressed', 'true');
    expect(await suggest()).toBeChecked();
  });

  it('runs one save at a time: both controls are off while it runs, and a change made meanwhile sends nothing', async () => {
    let answer!: (response: Response) => void;
    const puts = settings(json({ suggest_picks: true, new_work_item_mode: 'manual' }));
    const write = api.authFetch.getMockImplementation()!;
    api.authFetch.mockImplementation((url: string, init?: RequestInit) => {
      if (url !== SETTINGS_URL || init?.method !== 'PUT') return write(url, init);
      puts.push(parseWorkSettings(JSON.parse(String(init.body))));
      return new Promise<Response>((resolve) => { answer = resolve; });
    });
    render(<FactoryWorkPane />);
    const toggle = await suggest();
    fireEvent.click(mode('Auto'));
    await waitFor(() => expect(puts).toEqual([{ suggest_picks: true, new_work_item_mode: 'auto' }]));
    /* The switch is a span, which says it is off in aria-disabled. */
    expect(toggle).toHaveAttribute('aria-disabled', 'true');
    expect(mode('Manual')).toBeDisabled();
    expect(mode('Auto')).toBeDisabled();
    fireEvent.click(toggle);
    fireEvent.click(mode('Manual'));
    expect(puts).toHaveLength(1);
    await act(async () => { answer(json({ suggest_picks: true, new_work_item_mode: 'auto' })); });
    await waitFor(() => expect(toggle).not.toHaveAttribute('aria-disabled'));
    expect(mode('Manual')).toBeEnabled();
    /* The next change carries what the first save stored. */
    fireEvent.click(toggle);
    await waitFor(() => expect(puts).toEqual([
      { suggest_picks: true, new_work_item_mode: 'auto' }, { suggest_picks: false, new_work_item_mode: 'auto' },
    ]));
    await act(async () => { answer(json({ suggest_picks: false, new_work_item_mode: 'auto' })); });
    await waitFor(() => expect(toggle).not.toBeChecked());
  });

  it('shows what the sidecar holds, read again, after a save fails', async () => {
    let stored = json({ suggest_picks: true, new_work_item_mode: 'manual' });
    api.authFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/worktrees-folder')) return json({}, 404);
      if (url === URL) return json({ branch_prefix: 'jdoe' });
      if (url === COORDINATOR_URL) return json({ use_coordinator: true });
      if (init?.method === 'PUT') {
        /* The save's answer is lost, and another window changed the other setting meanwhile. */
        stored = json({ suggest_picks: false, new_work_item_mode: 'auto' });
        return json({ detail: 'unavailable' }, 503);
      }
      return stored;
    });
    render(<FactoryWorkPane />);
    fireEvent.click(await suggest());
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t save this setting. Try again.');
    expect(await suggest()).not.toBeChecked();
    expect(mode('Auto')).toHaveAttribute('aria-pressed', 'true');
    expect(await suggest()).not.toHaveAttribute('aria-disabled');
    expect(mode('Manual')).toBeEnabled();
  });

  it('shows the settings from before the change when the read after a failed save fails too', async () => {
    let reads = 0;
    api.authFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/worktrees-folder')) return json({}, 404);
      if (url === URL) return json({ branch_prefix: 'jdoe' });
      if (url === COORDINATOR_URL) return json({ use_coordinator: true });
      if (init?.method === 'PUT') return json({ detail: 'unavailable' }, 503);
      reads += 1;
      return reads === 1 ? json({ suggest_picks: true, new_work_item_mode: 'manual' }) : json({}, 500);
    });
    render(<FactoryWorkPane />);
    await suggest();
    fireEvent.click(mode('Auto'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t save this setting. Try again.');
    expect(mode('Manual')).toHaveAttribute('aria-pressed', 'true');
    expect(await suggest()).toBeChecked();
    expect(reads).toBe(2);
  });

  it('shows no rows for a sidecar that predates the settings', async () => {
    settings(json({}, 404));
    render(<FactoryWorkPane />);
    await screen.findByRole('textbox', { name: 'Branch prefix' });
    await screen.findByRole('switch', { name: 'Use a coordinator for new work' });
    expect(screen.queryByRole('region', { name: 'How work runs' })).toBeNull();
  });

  it('says when the read failed, and reads again on Try again', async () => {
    let answer = json({}, 500);
    api.authFetch.mockImplementation(async (url: string) => {
      if (url.endsWith('/worktrees-folder')) return json({}, 404);
      if (url === URL) return json({ branch_prefix: 'jdoe' });
      if (url === COORDINATOR_URL) return json({ use_coordinator: true });
      return answer;
    });
    render(<FactoryWorkPane />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t read the work settings.');
    answer = json({ suggest_picks: true, new_work_item_mode: 'auto' });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await suggest()).toBeChecked();
  });

  it('reads a stored body and refuses any other', () => {
    expect(parseWorkSettings({ suggest_picks: false, new_work_item_mode: 'auto' })).toEqual({ suggest_picks: false, new_work_item_mode: 'auto' });
    expect(() => parseWorkSettings({ suggest_picks: 'yes', new_work_item_mode: 'auto' })).toThrow(MalformedBody);
    expect(() => parseWorkSettings({ suggest_picks: true, new_work_item_mode: 'always' })).toThrow(MalformedBody);
    expect(() => parseWorkSettings(null)).toThrow(MalformedBody);
  });
});
