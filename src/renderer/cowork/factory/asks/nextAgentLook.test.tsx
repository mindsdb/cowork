/* The look of a hand-off's suggested picks in Normal Dark, as D-NextMore
   and R7-Asks draw it: "<Agent> suggests these picks" in 12px #8A97AE at
   line height 1.5 on the title's baseline, and the effort pill's Suggested
   tag in 10.5px, weight 600, #67E8F9, with a 1px border at 35% of the
   accent, 4px corners and padding 0 5px. The Inbox's card and the work item
   page's Details draw both. happy-dom does no layout, so the baseline is the
   head's `align-items: baseline` with the title and the line side by side in
   it; the built card's measured baselines are in the board-beside-built
   evidence. The styles come from the CSS files the app loads. */
import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import type { WorktreeCall, WorktreePreview } from '../../../../shared/factory-worktree';
import { ask } from '../inbox/inboxFixtures';
import { WorkItemStartAsks } from '../start/WorkItemStartAsks';
import { checksTab, openDetails } from './askRowsTesting';
import { FactoryAskCards } from './FactoryAskCards';
import type { AskProposal, FactoryAsk } from './types';

const host = vi.hoisted(() => ({
  previewWorktree: vi.fn(async (): Promise<WorktreeCall<WorktreePreview>> => ({ kind: 'ok', value: {
    held_by: null, holder_session_id: null, holder_busy: false, holder_background: false, holder_state_since: null, uncommitted: [], ports: {},
  } })),
  supportsHostedClaude: () => true, supportsEngine: () => true, readMemory: async () => null,
  preflight: vi.fn(async (): Promise<readonly LaunchCheck[]> => []), readPermission: vi.fn(async () => null),
  checkBranch: vi.fn(async () => ({ ok: false, error: 'unavailable' } as const)),
  heldSetup: vi.fn(async () => null), launch: vi.fn(), onOpened: vi.fn(() => () => {}), agents: async () => [],
}));
vi.mock('../../../platform/host', async actual => ({ ...await actual<typeof import('../../../platform/host')>(), factoryLaunch: host }));
vi.mock('../../code/api', () => ({
  codingApi: { project: async () => ({ resources: [] }), models: async () => ({ items: [] }) },
  projectResources: () => [],
}));
vi.mock('../start/firstStart', async actual => ({
  ...await actual<typeof import('../start/firstStart')>(), readFirstStart: vi.fn(async () => null), readLaunchOpening: vi.fn(async () => null),
}));

const STYLES = ['../../styles/globals.css', '../parts/parts.css', 'ask-cards.css', '../start/start-box.css'];
const css = (file: string) => readFileSync(join(__dirname, file), 'utf8');

/* The look the card draws in: Normal Dark, or another dark look. */
function look(skin: 'normal' | '8bit') {
  document.body.dataset.skin = skin;
  document.body.dataset.theme = 'dark';
}

beforeEach(() => {
  for (const file of STYLES) {
    const style = document.createElement('style');
    style.dataset.file = file;
    style.textContent = css(file);
    document.head.appendChild(style);
  }
  look('normal');
});
afterEach(() => {
  document.head.querySelectorAll('style[data-file]').forEach(style => style.remove());
  delete document.body.dataset.skin;
  delete document.body.dataset.theme;
});

const WORK_ITEM = '00000012-0000-4000-8000-000000000012';
const OPUS = 'claude-opus-5-5';
const MODELS = [{ id: OPUS, name: 'Opus 5.5' }];
const MODEL_META = { modelEfforts: { [OPUS]: { efforts: ['low', 'medium', 'high', 'xhigh', 'max'] } } };
const proposal: AskProposal = {
  flow_agent: 'build', harness: 'claude_code', launch_mode: 'own_login', model: OPUS, effort: 'xhigh', ultracode: false,
  start_line: 'Build work item 00000012.', proposed_by_session_id: null, proposed_by_name: null,
};
const SUGGESTION = { by: 'start_work', pick: { harness: 'claude_code', model: OPUS, effort: 'xhigh', ultracode: false } } as const;
const handoff = (suggested: boolean): FactoryAsk => ask('handoff-build', {
  kind: 'next_agent', work_item_id: WORK_ITEM, session_id: 'start-12', opened_seq: 51, summary: 'Ready to build',
  handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
  proposal: { ...proposal, ...(suggested && { suggestion: SUGGESTION }) },
});

/* The Inbox draws the hand-off as a card; the work item page as a row whose
   Details holds the card. */
const SURFACES = {
  "the Inbox's card": async (row: FactoryAsk) => {
    render(<FactoryAskCards asks={[row]} onAnswer={vi.fn()} onOpenTerminal={vi.fn()} models={MODELS} modelMeta={MODEL_META} />);
  },
  "the work item page's Details": async (row: FactoryAsk) => {
    render(<WorkItemStartAsks asks={[row]} workItemId={WORK_ITEM} storeKey="owner" projectId="p1" answer={vi.fn()} models={MODELS}
      modelMeta={MODEL_META} />);
    await openDetails();
    checksTab();
  },
};
const SUGGESTER = 'Start work suggests these picks';
const effortPill = () => screen.getByRole('button', { name: 'Effort' });

describe.each(Object.entries(SURFACES))("a hand-off's suggested picks on %s", (_surface, show) => {
  it("names the agent that suggested them in 12px #8A97AE at line height 1.5, on the title's baseline", async () => {
    await show(handoff(true));
    const line = screen.getByText(SUGGESTER);
    const head = line.parentElement!;
    const title = screen.getByRole('heading', { name: 'Start Build?' });
    expect([...head.children]).toEqual([title, line]);
    expect(getComputedStyle(head).display).toBe('flex');
    expect(getComputedStyle(head).alignItems).toBe('baseline');
    const suggester = getComputedStyle(line);
    expect(suggester.fontSize).toBe('12px');
    expect(suggester.color).toBe('#8A97AE');
    expect(suggester.lineHeight).toBe('1.5');
  });

  it('marks the effort pill with the Suggested tag in 10.5px, weight 600, #67E8F9, a 1px border at 35% of the accent, 4px corners and padding 0 5px', async () => {
    await show(handoff(true));
    const tag = getComputedStyle(effortPill().querySelector('.factory-start__suggested')!);
    expect(tag.fontSize).toBe('10.5px');
    expect(tag.fontWeight).toBe('600');
    expect(tag.color).toBe('#67E8F9');
    expect(tag.borderRadius).toBe('4px');
    expect(tag.padding).toBe('0px 5px');
    expect(tag.lineHeight).toBe('1.5');
    /* happy-dom drops a color-mix() value, so the border is read from the one
       rule that styles the tag. */
    const rules = css('../start/start-box.css').match(/[^}]*\.factory-start__suggested[^{]*\{[^}]*\}/g) ?? [];
    expect(rules).toHaveLength(1);
    expect(rules[0]).toContain('border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);');
  });

  it('draws neither the line nor the tag where nothing was suggested', async () => {
    await show(handoff(false));
    expect(screen.getByRole('heading', { name: 'Start Build?' })).toBeVisible();
    expect(screen.queryByText(SUGGESTER)).toBeNull();
    expect(effortPill()).toHaveTextContent(/^Xhigh$/);
  });
});

/* Another dark look keeps its own accent: the tag's ink is a mix of its
   tokens, not Normal Dark's #67E8F9 (parts.css). */
it("draws the Suggested tag in another dark look's own ink", async () => {
  look('8bit');
  await SURFACES["the Inbox's card"](handoff(true));
  expect(getComputedStyle(effortPill().querySelector('.factory-start__suggested')!).color).not.toBe('#67E8F9');
});
