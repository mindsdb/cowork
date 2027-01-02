// Task-mode pills / samples / chip (ENG-1594): data integrity, pill
// selection, sample picking, and the removable chip in the composer toolbar.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Ico from '../Icons';
import { TASK_MODES, FEATURED_EXAMPLES_MODE, findArrival, composeModeMessage, modeMessage, resemblesSample } from './taskModes';
import { sampleId } from '../../lib/consoleHandoff';
import { HABIT_TRACKER_PROMPT } from '../onboarding/steps';
import enChat from '../../../../shared/i18n/locales/en/chat.json';
import TaskModePills from './TaskModePills';
import TaskModeSamples from './TaskModeSamples';

describe('TASK_MODES data', () => {
  it('ships exactly the 9 agreed modes', () => {
    expect(TASK_MODES.map((m) => m.id)).toEqual([
      'slides', 'reports', 'email', 'website', 'apps', 'spreadsheet', 'visualization', 'wide-research', 'games',
    ]);
  });

  it('every sample label has its English catalog entry, so every language can translate it', () => {
    for (const m of TASK_MODES) {
      m.samples.forEach((s, i) => {
        expect(enChat.taskModes[m.id]?.samples?.[String(i)], `${m.id} sample ${i}`).toBe(s.label);
      });
    }
  });

  it('every mode is complete and its icon key exists', () => {
    for (const m of TASK_MODES) {
      expect(m.pillLabel).toBeTruthy();
      expect(m.chipLabel).toBeTruthy();
      expect(m.placeholder).toBeTruthy();
      expect(m.instruction).toBeTruthy();
      expect(['cards', 'rows']).toContain(m.samplesVariant);
      expect(m.samples.length).toBeGreaterThanOrEqual(4);
      for (const s of m.samples) {
        expect(s.label).toBeTruthy();
        // The inserted prompt is the full detailed text, not the row label.
        expect(s.prompt.length).toBeGreaterThan(s.label.length);
      }
      expect(typeof Ico[m.icon]).toBe('function');
    }
  });

  it('every arrival opens one of its own mode\'s examples, with a heading every language can translate', () => {
    const reports = TASK_MODES.find((m) => m.id === 'reports');
    expect(Object.keys(reports.arrivals).sort()).toEqual(['analyze', 'automate', 'dashboard']);
    for (const m of TASK_MODES) {
      for (const [id, arrival] of Object.entries(m.arrivals ?? {})) {
        expect(m.samples).toContain(arrival.sample);
        expect(enChat.taskModes[m.id].arrivals[id].heading).toBe(arrival.heading);
      }
    }
    expect(findArrival('reports', 'automate').sample.label).toBe('A report that updates itself');
    for (const start of [null, 'make', 'toString']) expect(findArrival('reports', start)).toBeNull();
    expect(findArrival('slides', 'make')).toBeNull();
  });

  it('opens each email link on an example that needs no file or connection, and works on nothing real', () => {
    const email = TASK_MODES.find((m) => m.id === 'email');
    expect(Object.keys(email.arrivals).sort()).toEqual(['follow-ups', 'marketing', 'prospecting']);
    for (const { sample } of Object.values(email.arrivals)) {
      expect(sample.ownData).toBe(false);
      expect(sample.next).toBeTruthy();
      expect(sample.prompt).toMatch(/made-up/);
      expect(sample.prompt).toMatch(/Don't send anything\.$/);
    }
    expect(email.arrivals.prospecting.sample.publicData).toBe(true);
  });

  // A console link names a sample by an id derived from its label, so two
  // samples with the same id would make a link open the wrong one.
  it('every sample has its own id across all modes', () => {
    const ids = TASK_MODES.flatMap((m) => m.samples.map((s) => `${m.id}/${sampleId(s.label)}`));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('keeps the habit tracker as an Apps example, with the prompt the onboarding step recognizes', () => {
    const apps = TASK_MODES.find((m) => m.id === 'apps');
    expect(apps.samples.find((s) => s.label === 'Build a habit tracker')?.prompt).toBe(HABIT_TRACKER_PROMPT);
  });

  it('features the cheap, reliable games first', () => {
    const games = TASK_MODES.find((m) => m.id === 'games');
    expect(games.samples.slice(0, 2).map((s) => s.label)).toEqual(['Classic snake game', 'Neon falling blocks']);
  });

  it('offers examples that start from the person\'s own file, notes or inbox', () => {
    const labels = TASK_MODES.flatMap((m) => m.samples.map((s) => s.label));
    expect(labels).toEqual(expect.arrayContaining([
      "Draft this week's update from last week's",
      'Summarize a document and draft my reply',
      'Clean up my spreadsheet and chart it',
      'Review what is on my plate this week',
    ]));
  });

  it('featured examples are existing samples, so their ids and prompts are the ones everywhere else', () => {
    const all = TASK_MODES.flatMap((m) => m.samples);
    expect(FEATURED_EXAMPLES_MODE.samples).toHaveLength(7);
    for (const sample of FEATURED_EXAMPLES_MODE.samples) expect(all).toContain(sample);
    expect(TASK_MODES.map((m) => m.id)).not.toContain(FEATURED_EXAMPLES_MODE.id);
    expect(typeof Ico[FEATURED_EXAMPLES_MODE.icon]).toBe('function');
  });

  it('adds nothing to what is sent from the featured examples, edited or not', () => {
    const [first] = FEATURED_EXAMPLES_MODE.samples;
    expect(composeModeMessage(FEATURED_EXAMPLES_MODE, first.prompt)).toBe(first.prompt);
    expect(composeModeMessage(FEATURED_EXAMPLES_MODE, 'my own task')).toBe('my own task');
  });

  it('sends a picked plain example as written, wherever the person edited it', () => {
    const mode = TASK_MODES.find((m) => m.instruction && m.samples.some((x) => x.plain));
    const sample = mode.samples.find((x) => x.plain);
    const middle = sample.prompt.replace(/\b\w{4,}\b/, 'changed');
    expect(middle).not.toBe(sample.prompt);
    expect(composeModeMessage(mode, middle, sample)).toBe(middle);
    // Without the pick, the instruction is still added.
    expect(composeModeMessage(mode, middle)).toBe(`${middle}\n\n${mode.instruction}`);
  });

  it('stops treating a picked plain example as one once the text is something else', () => {
    const mode = TASK_MODES.find((m) => m.instruction && m.samples.some((x) => x.plain));
    const sample = mode.samples.find((x) => x.plain);
    expect(resemblesSample(sample, sample.prompt.replace(/\b\w{4,}\b/, 'changed'))).toBe(true);
    expect(resemblesSample(sample, 'AI in 2026')).toBe(false);
    expect(resemblesSample(sample, '')).toBe(false);
  });

  it('adds no instruction when a placed example is replaced by the person\'s own request', () => {
    // Every example of every mode, plain or not: what was sent is the person's
    // request, not the example's, so the mode's line would describe a request
    // they did not make. A mode's `rule` is a limit that fits any request, so
    // it alone stays.
    for (const mode of TASK_MODES.filter((m) => m.instruction)) {
      const text = mode.rule ? `plan a birthday party\n\n${mode.rule}` : 'plan a birthday party';
      for (const sample of mode.samples) {
        expect(modeMessage(mode, 'plan a birthday party', sample)).toEqual({ text, modeLine: 'replaced_example' });
      }
    }
  });

  it('adds the instruction to a placed example only while the example is all still there', () => {
    const viz = TASK_MODES.find((m) => m.id === 'visualization');
    const heatmap = viz.samples.find((s) => s.label === 'Show weekly sales activity via heatmap');
    const slides = TASK_MODES.find((m) => m.id === 'slides');
    const weekly = slides.samples.find((s) => s.label === 'Automate weekly team status reporting');
    const replaced = (mode, sample, text) => expect(modeMessage(mode, text, sample))
      .toEqual({ text, modeLine: 'replaced_example' });

    // Different requests that keep most of the example's words, even its opening.
    replaced(viz, heatmap, 'Write an email about weekly sales activity across regions and product categories, '
      + 'and highlight the peaks and the weak spots. Do not create a chart.');
    replaced(slides, weekly, 'Create a weekly email for my team covering milestones, completed tasks, blockers, '
      + 'and upcoming priorities. Keep it short. No slides.');
    // Any edit inside the example sends it as the person's own request, without the line.
    replaced(slides, weekly, weekly.prompt.replace('presentation template with slides', 'email'));
    replaced(viz, heatmap, heatmap.prompt.replace('regions', 'the EMEA regions'));
    replaced(slides, weekly, '');

    // Text added before or after the example keeps the line.
    const after = `${weekly.prompt} Ten slides.`;
    expect(modeMessage(slides, after, weekly)).toEqual({ text: `${after}\n\n${slides.instruction}`, modeLine: 'appended' });
    const before = `For the EMEA team: ${weekly.prompt}`;
    expect(modeMessage(slides, before, weekly)).toEqual({ text: `${before}\n\n${slides.instruction}`, modeLine: 'appended' });
  });

  it('still adds the instruction to an edited ordinary example, and says what it did', () => {
    const slides = TASK_MODES.find((m) => m.id === 'slides');
    const ordinary = slides.samples.find((s) => !s.plain);
    const edited = `${ordinary.prompt} Ten slides.`;
    expect(modeMessage(slides, edited, ordinary)).toEqual({ text: `${edited}\n\n${slides.instruction}`, modeLine: 'appended' });
    expect(modeMessage(slides, ordinary.prompt, ordinary)).toEqual({ text: ordinary.prompt, modeLine: 'example' });
    expect(modeMessage(slides, 'my own deck')).toEqual({ text: `my own deck\n\n${slides.instruction}`, modeLine: 'appended' });
    expect(modeMessage(null, 'hello')).toEqual({ text: 'hello', modeLine: null });
    expect(modeMessage(FEATURED_EXAMPLES_MODE, 'hello')).toEqual({ text: 'hello', modeLine: null });
  });

  it('composeModeMessage APPENDS the instruction (titles derive from the message head)', () => {
    const slides = TASK_MODES[0];
    expect(composeModeMessage(slides, 'AI in 2026')).toBe('AI in 2026\n\nCreate a slide presentation.');
    expect(composeModeMessage(null, 'hello')).toBe('hello');
  });

  it('keeps a plain sample as written when the person adds a paste or details', () => {
    const slides = TASK_MODES.find((m) => m.id === 'slides');
    const update = slides.samples.find((s) => s.label === "Draft this week's update from last week's");
    expect(update.plain).toBe(true);
    const sent = `${update.prompt}\n\nWeek 42: shipped the export.`;
    // A weekly update is not a slide deck, so the mode's line must not be added.
    expect(composeModeMessage(slides, sent)).toBe(sent);
  });

  it('still adds the instruction to text typed from scratch in a mode, and to an edited ordinary sample', () => {
    const slides = TASK_MODES.find((m) => m.id === 'slides');
    expect(composeModeMessage(slides, 'my own deck')).toBe(`my own deck\n\n${slides.instruction}`);
    const ordinary = slides.samples[0];
    expect(ordinary.plain).toBeUndefined();
    expect(composeModeMessage(slides, `${ordinary.prompt} More.`)).toBe(`${ordinary.prompt} More.\n\n${slides.instruction}`);
  });

  it('marks exactly the examples that sit in a mode their instruction does not fit', () => {
    const plain = TASK_MODES.flatMap((m) => m.samples.filter((s) => s.plain).map((s) => s.label));
    expect(plain.sort()).toEqual([
      "Draft this week's update from last week's",
      'Choose a local model that fits my computer',
      'Explain an error and suggest a fix',
      'Review what is on my plate this week',
      'Summarize a document and draft my reply',
      'Pull key terms out of a contract',
      'Coach me on a deal from a call transcript',
      'Turn meeting notes into action items',
      'Make a study guide from course material',
    ].sort());
  });

  describe('Email asks before sending anything the person asked for', () => {
    const email = TASK_MODES.find((m) => m.id === 'email');
    const ask = 'Before sending any email, show it to me and ask me first.';

    it('adds it after the instruction to a request typed in Email', () => {
      expect(email.rule).toBe(ask);
      const typed = 'Thank the three clients I met this week and send it to them.';
      expect(modeMessage(email, typed)).toEqual({ text: `${typed}\n\nWrite the emails. ${ask}`, modeLine: 'appended' });
    });

    it('keeps it when a placed example was rewritten into their own request, where the instruction is left off', () => {
      const leads = email.samples[0];
      const rewritten = 'Email my five newest leads and send each one a hello.';
      expect(modeMessage(email, rewritten, leads)).toEqual({ text: `${rewritten}\n\n${ask}`, modeLine: 'replaced_example' });
    });

    it('leaves an example sent as written alone, which already says not to send', () => {
      email.samples.forEach((sample) => {
        expect(modeMessage(email, sample.prompt, sample)).toEqual({ text: sample.prompt, modeLine: 'example' });
      });
      email.samples.slice(0, 3).forEach((sample) => expect(sample.prompt).toMatch(/Don't send anything\.$/));
    });

    it('is Email\'s alone', () => {
      expect(TASK_MODES.filter((m) => m.rule).map((m) => m.id)).toEqual(['email']);
      const slides = TASK_MODES.find((m) => m.id === 'slides');
      expect(composeModeMessage(slides, 'my own deck')).toBe(`my own deck\n\n${slides.instruction}`);
    });
  });

  it('composeModeMessage skips the instruction for an untouched sample prompt (no doubled signal)', () => {
    const games = TASK_MODES.find((m) => m.id === 'games');
    const snake = games.samples.find((s) => s.label === 'Classic snake game');
    expect(composeModeMessage(games, snake.prompt)).toBe(snake.prompt);
    // An edited sample is user text again — the instruction comes back.
    expect(composeModeMessage(games, `${snake.prompt} Make it two-player.`))
      .toBe(`${snake.prompt} Make it two-player.\n\n${games.instruction}`);
  });
});

describe('TaskModePills', () => {
  it('renders all 7 pills and hands the picked mode to onPick', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<TaskModePills onPick={onPick} />);
    for (const m of TASK_MODES) {
      expect(screen.getByRole('button', { name: m.pillLabel })).toBeInTheDocument();
    }
    await user.click(screen.getByRole('button', { name: 'Create slides' }));
    expect(onPick).toHaveBeenCalledWith(TASK_MODES[0]);
  });
});

describe('TaskModeSamples', () => {
  it('cards variant shows the heading and one card per sample', () => {
    const slides = TASK_MODES.find((m) => m.id === 'slides');
    render(<TaskModeSamples mode={slides} onPick={vi.fn()} />);
    expect(screen.getByText('Sample prompts')).toBeInTheDocument();
    for (const s of slides.samples) expect(screen.getByRole('button', { name: s.label })).toBeInTheDocument();
  });

  it('rows variant shows no heading and picks the clicked sample FULL prompt', async () => {
    const user = userEvent.setup();
    const games = TASK_MODES.find((m) => m.id === 'games');
    const onPick = vi.fn();
    render(<TaskModeSamples mode={games} onPick={onPick} />);
    expect(screen.queryByText('Sample prompts')).not.toBeInTheDocument();
    const snake = games.samples.find((s) => s.label === 'Classic snake game');
    await user.click(screen.getByRole('button', { name: snake.label }));
    expect(onPick).toHaveBeenCalledWith(snake.prompt);
  });

  it('marks no row busy or unavailable without a busy prompt, as Cowork home draws them', () => {
    render(<TaskModeSamples mode={TASK_MODES.find((m) => m.id === 'games')} onPick={vi.fn()} />);
    for (const button of screen.getAllByRole('button')) {
      expect(button).not.toHaveAttribute('aria-busy');
      expect(button).not.toHaveAttribute('aria-disabled');
    }
  });

  it('while a prompt is busy, shows its row busy and takes no pick on any row', async () => {
    const user = userEvent.setup();
    const games = TASK_MODES.find((m) => m.id === 'games');
    const [first, second] = games.samples;
    const onPick = vi.fn();
    render(<TaskModeSamples mode={games} onPick={onPick} busyPrompt={first.prompt} />);
    expect(screen.getByRole('button', { name: first.label })).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: second.label })).not.toHaveAttribute('aria-busy');
    for (const button of screen.getAllByRole('button')) expect(button).toHaveAttribute('aria-disabled', 'true');
    await user.click(screen.getByRole('button', { name: second.label }));
    await user.click(screen.getByRole('button', { name: first.label }));
    expect(onPick).not.toHaveBeenCalled();
  });
});
