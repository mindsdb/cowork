/*
 * The tag at the end of an ask card's line in an Auto work item: "Auto
 * answers this" where the sidecar gave the ask an answer for Auto, and
 * "Needs you" where it gave none. A Manual work item's card shows no
 * tag. The Inbox draws the card itself; the work item page draws a row,
 * which shows the tag beside its buttons, and whose Details holds the card's
 * line as its subtitle. The styles come from the CSS files the app loads, in
 * Normal Dark. happy-dom does no layout, so the ellipsis is the line's
 * overflow, white-space and text-overflow.
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkItemMode } from '../../../../shared/factory-contract';
import { ask, draftPrAsk } from '../inbox/inboxFixtures';
import { WorkItemStartAsks } from '../start/WorkItemStartAsks';
import { openDetails } from './askRowsTesting';
import { FactoryAskCards } from './FactoryAskCards';
import type { FactoryAsk } from './types';

vi.mock('../start/firstStart', async actual => ({
  ...await actual<typeof import('../start/firstStart')>(), readFirstStart: vi.fn(async () => null), readLaunchOpening: vi.fn(async () => null),
}));

const STYLES = ['../../styles/globals.css', '../parts/parts.css', 'ask-cards.css', '../start/start-box.css'];

beforeEach(() => {
  for (const file of STYLES) {
    const style = document.createElement('style');
    style.dataset.file = file;
    style.textContent = readFileSync(join(__dirname, file), 'utf8');
    document.head.appendChild(style);
  }
  document.body.dataset.skin = 'normal';
  document.body.dataset.theme = 'dark';
});
afterEach(() => {
  document.head.querySelectorAll('style[data-file]').forEach(style => style.remove());
  delete document.body.dataset.skin;
  delete document.body.dataset.theme;
});

const WORK_ITEM = '00000012-0000-4000-8000-000000000012';
const TITLE = 'Add retry to the sync job';
const LINE = `Build · ${TITLE}`;
/* Build's own question with a suggested answer, which the sidecar marks for Auto. */
const question = (fields: Partial<FactoryAsk> = {}) => ask('question', {
  kind: 'question', source: 'mcp', expiry_effect: 'no_answer', work_item_id: WORK_ITEM, session_id: 'build-12', summary: 'Back off exponentially, or retry every 30 seconds?',
  questions: [{ text: 'Back off exponentially, or retry every 30 seconds?', multi_select: false, is_other: true, suggested: 'Exponential',
    options: [{ label: 'Exponential', description: null }, { label: 'Every 30 s', description: null }] }],
  auto: { decision: 'answer', option: 'Exponential' }, ...fields,
});
/* A permission, which Auto leaves to the agent's rules: no answer for Auto. */
const permission = () => ask('permission', {
  work_item_id: WORK_ITEM, session_id: 'build-13', summary: 'Run make deploy?',
  grant: { type: 'command', command: 'make deploy', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] },
});
/* Build's own plan in its Claude Code tab, which the sidecar marks for Auto. */
const hookPlan = () => ask('plan', {
  kind: 'plan_review', source: 'hook', harness: 'claude_code', handoff: null, work_item_id: WORK_ITEM, session_id: 'build-14',
  summary: 'ExitPlanMode', plan: 'Retry the sync job three times with backoff.', auto: { decision: 'plan_accepted' },
});
/* Build's push and draft PR, which reach other people, so Auto leaves them to you. */
const draftPr = () => draftPrAsk('draft-pr', { work_item_id: WORK_ITEM, session_id: 'build-15' });

/* The Inbox's card list, in a work item of the given mode. */
function inbox(asks: FactoryAsk[], mode: WorkItemMode | undefined) {
  return render(<FactoryAskCards asks={asks} workItemTitle={() => TITLE} workItemMode={() => mode}
    onAnswer={vi.fn()} onOpenTerminal={vi.fn()} />);
}
const lineOf = (text: string) => screen.getByRole('button', { name: text });

describe("an ask card's line in an Auto work item", () => {
  it('ends with "Auto answers this" in the Suggested tag where the sidecar gave the ask an answer for Auto', () => {
    inbox([question()], 'auto');
    const line = lineOf(LINE);
    const tag = screen.getByText('Auto answers this');
    expect([...line.parentElement!.children]).toEqual([line, tag]);
    expect(tag).toHaveClass('factory-start__suggested');
    expect(screen.queryByText('Needs you')).toBeNull();
  });

  it('ends with "Needs you" in the amber tag where the sidecar gave the ask no answer for Auto', () => {
    inbox([permission()], 'auto');
    const line = lineOf(LINE);
    const tag = screen.getByText('Needs you');
    expect([...line.parentElement!.children]).toEqual([line, tag]);
    expect(tag).not.toHaveClass('factory-start__suggested');
    expect(screen.queryByText('Auto answers this')).toBeNull();
  });

  it('shows no tag in a Manual work item, nor where the card does not know the mode, nor once the ask closes', () => {
    const view = inbox([question(), permission()], 'manual');
    expect(screen.queryByText('Auto answers this')).toBeNull();
    expect(screen.queryByText('Needs you')).toBeNull();
    for (const line of screen.getAllByRole('button', { name: LINE })) expect(getComputedStyle(line).whiteSpace).not.toBe('nowrap');
    view.rerender(<FactoryAskCards asks={[question(), permission()]} workItemTitle={() => TITLE} onAnswer={vi.fn()} onOpenTerminal={vi.fn()} />);
    expect(screen.queryByText('Auto answers this')).toBeNull();
    expect(screen.queryByText('Needs you')).toBeNull();
    view.rerender(<FactoryAskCards asks={[question({ state: 'answered', answered_in: 'auto' })]} workItemTitle={() => TITLE}
      workItemMode={() => 'auto'} onAnswer={vi.fn()} onOpenTerminal={vi.fn()} />);
    expect(lineOf(`${LINE} · Answered by Auto`)).toBeVisible();
    expect(screen.queryByText('Auto answers this')).toBeNull();
    expect(screen.queryByText('Needs you')).toBeNull();
  });

  it('keeps the line, and its focus, when Auto answers the ask and the tag goes', () => {
    const view = inbox([question()], 'auto');
    const line = lineOf(LINE);
    line.focus();
    view.rerender(<FactoryAskCards asks={[question({ state: 'answered', answered_in: 'auto' })]} workItemTitle={() => TITLE}
      workItemMode={() => 'auto'} onAnswer={vi.fn()} onOpenTerminal={vi.fn()} />);
    expect(screen.queryByText('Auto answers this')).toBeNull();
    expect(lineOf(`${LINE} · Answered by Auto`)).toBe(line);
    expect(line).toHaveFocus();
  });

  it('shortens the line with an ellipsis before the tag gives way, with the tag at the right edge', () => {
    inbox([permission()], 'auto');
    const line = getComputedStyle(lineOf(LINE));
    expect(line.overflow).toBe('hidden');
    expect(line.textOverflow).toBe('ellipsis');
    expect(line.whiteSpace).toBe('nowrap');
    expect(line.minWidth).toBe('0');
    const row = getComputedStyle(lineOf(LINE).parentElement!);
    expect(row.display).toBe('flex');
    expect(row.alignItems).toBe('center');
    expect(row.gap).toBe('8px');
    const tag = getComputedStyle(screen.getByText('Needs you'));
    expect(tag.flexShrink).toBe('0');
    expect(tag.marginLeft).toBe('auto');
  });

  it('draws "Needs you" as the amber "you" tag: #FBBF24 fill, #1a1300 text, 10.5px at weight 600 on a 16px line, 4px corners, padding 0 5px', () => {
    inbox([permission()], 'auto');
    const tag = getComputedStyle(screen.getByText('Needs you'));
    expect(tag.backgroundColor.toUpperCase()).toBe('#FBBF24');
    expect(tag.color).toBe('#1a1300');
    expect(tag.fontSize).toBe('10.5px');
    expect(tag.fontWeight).toBe('600');
    expect(tag.lineHeight).toBe('16px');
    expect(tag.borderRadius).toBe('4px');
    expect(tag.padding).toBe('0px 5px');
  });

  it('draws "Auto answers this" as the Suggested tag: 10.5px, weight 600, #67E8F9, 4px corners, padding 0 5px', () => {
    inbox([question()], 'auto');
    const tag = getComputedStyle(screen.getByText('Auto answers this'));
    expect(tag.fontSize).toBe('10.5px');
    expect(tag.fontWeight).toBe('600');
    expect(tag.color).toBe('#67E8F9');
    expect(tag.borderRadius).toBe('4px');
    expect(tag.padding).toBe('0px 5px');
    expect(tag.marginLeft).toBe('auto');
  });

  /* An open draft PR card draws no who-line in a Manual work item, as the
     D-DraftPR board draws it, and draws it for its tag in an Auto one. */
  it('ends an open draft PR card\'s line with "Needs you" in an Auto work item, and draws no line in a Manual one', () => {
    const view = inbox([draftPr()], 'auto');
    const tag = screen.getByText('Needs you');
    /* The work item's title can be the message its first agent started with, so the line leaves it out. */
    expect(tag.previousElementSibling?.textContent).toBe('Build');
    expect(tag.previousElementSibling).toHaveClass('factory-ask__line');
    view.rerender(<FactoryAskCards asks={[draftPr()]} workItemTitle={() => TITLE} workItemMode={() => 'manual'}
      onAnswer={vi.fn()} onOpenTerminal={vi.fn()} />);
    expect(screen.queryByText('Needs you')).toBeNull();
    expect(document.querySelector('.factory-ask__line')).toBeNull();
  });

  it("ends a folded plan's first line with the tag", async () => {
    inbox([hookPlan()], 'auto');
    await userEvent.click(lineOf(LINE));
    const tag = await screen.findByText('Auto answers this');
    expect(tag.previousElementSibling?.tagName).toBe('B');
    expect(tag.closest('.factory-ask__plan-line')).not.toBeNull();
  });

  it("ends a row on the work item page with the tag, right after the row's line, before Details opens", () => {
    const page = (asks: FactoryAsk[], mode: WorkItemMode) => <WorkItemStartAsks asks={asks} workItemId={WORK_ITEM} workItemTitle={TITLE}
      workItemMode={mode} storeKey="owner" projectId="p1" answer={vi.fn()} agentName={() => 'Build'} />;
    const view = render(page([question()], 'auto'));
    const row = () => document.querySelector<HTMLElement>('.factory-ask-row')!;
    expect(within(row()).getByText('Auto answers this').previousElementSibling).toHaveClass('factory-ask-row__text');
    /* The same question with no answer for Auto waits on the person. */
    view.rerender(page([question({ auto: undefined })], 'auto'));
    expect(within(row()).getByText('Needs you').previousElementSibling).toHaveClass('factory-ask-row__text');
    view.rerender(page([question({ auto: undefined })], 'manual'));
    expect(within(row()).queryByText('Needs you')).toBeNull();
    expect(within(row()).queryByText('Auto answers this')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it("ends the work item page's Details subtitle with the same tag, from the page's mode", async () => {
    const view = render(<WorkItemStartAsks asks={[question()]} workItemId={WORK_ITEM} workItemTitle={TITLE} workItemMode="auto"
      storeKey="owner" projectId="p1" answer={vi.fn()} agentName={() => 'Build'} />);
    let details = await openDetails();
    expect(details.getByText('Auto answers this').previousElementSibling).toHaveTextContent(LINE);
    view.rerender(<WorkItemStartAsks asks={[question({ auto: undefined })]} workItemId={WORK_ITEM} workItemTitle={TITLE} workItemMode="auto"
      storeKey="owner" projectId="p1" answer={vi.fn()} agentName={() => 'Build'} />);
    details = within(screen.getByRole('dialog'));
    expect(details.getByText('Needs you').previousElementSibling).toHaveTextContent(LINE);
    view.rerender(<WorkItemStartAsks asks={[question()]} workItemId={WORK_ITEM} workItemTitle={TITLE} workItemMode="manual"
      storeKey="owner" projectId="p1" answer={vi.fn()} agentName={() => 'Build'} />);
    details = within(screen.getByRole('dialog'));
    expect(details.getByText(LINE)).toBeVisible();
    expect(details.queryByText('Auto answers this')).toBeNull();
    expect(details.queryByText('Needs you')).toBeNull();
  });
});
