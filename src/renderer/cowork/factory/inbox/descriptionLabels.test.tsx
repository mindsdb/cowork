import { render, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import { addedBlocks, blockLabelLines, labelBlocks } from './workItemView';

vi.mock('../../lib/skillsStore', () => ({ useSkillNames: () => new Set() }));

/* The description as the Library's reader draws it, with the label of each
   block that `after` added to `before`, as the work item's page draws it
   (LabeledDescription). */
function drawn(before: string, after: string) {
  const labels = addedBlocks(before, after).map(block => ({ ...block.spot, label: 'Review, 2 min ago:' }));
  return render(<MarkdownContent text={labelBlocks(after, labels)} reader lineLabels={blockLabelLines(after, labels)} />).container;
}

/* Each block the reader draws with a line, by its line and its words. */
const blockLines = (container: HTMLElement) => [...container.querySelectorAll('[data-line]')]
  .map(block => [block.getAttribute('data-line'), block.textContent]);

const TABLE = '| Check | Result |\n| - | - |\n| Unit tests | Pass |';

/* An append that is only a table, a checklist or a code block has no line a
   label can go before. The reader still draws the block as a block, on its
   own line, with the label over it or in it. */
describe("the reader's labels over a block with no line that takes one", () => {
  it('draws the label as its own paragraph between a heading and the table under it', () => {
    const container = drawn('Retry the sync job.', 'Retry the sync job.\n\n## Checks\n\n' + TABLE);
    const label = within(container).getByText('Review, 2 min ago:');
    expect(label.tagName).toBe('STRONG');
    const paragraph = label.closest('p') as HTMLElement;
    expect(paragraph).toHaveTextContent(/^Review, 2 min ago:$/);
    expect(paragraph.getAttribute('data-line')).toBe('4');
    const table = container.querySelector('table') as HTMLElement;
    expect(table.getAttribute('data-line')).toBe('5');
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    expect(within(table).getByText('Unit tests')).toBeInTheDocument();
    expect(container.querySelector('h2')?.getAttribute('data-line')).toBe('3');
    expect(container.querySelector('p[data-line="1"]')).toHaveTextContent(/^Retry the sync job\.$/);
  });

  it("draws a table under the person's paragraph with the label in its first cell, and leaves the paragraph's words alone", () => {
    const container = drawn('Retry the sync job.', 'Retry the sync job.\n\n' + TABLE);
    const table = container.querySelector('table') as HTMLElement;
    expect(table.getAttribute('data-line')).toBe('3');
    const head = within(table).getAllByRole('columnheader');
    expect(head.map(cell => cell.textContent)).toEqual(['Review, 2 min ago: Check', 'Result']);
    expect(within(head[0]).getByText('Review, 2 min ago:').tagName).toBe('STRONG');
    expect(container.querySelector('p[data-line="1"]')).toHaveTextContent(/^Retry the sync job\.$/);
  });

  it("draws a checklist's box with the label after it", () => {
    const container = drawn('Retry the sync job.', 'Retry the sync job.\n\n- [ ] Deploy it.\n- [ ] Watch the retries.');
    const item = within(container).getByText('Review, 2 min ago:').closest('li') as HTMLElement;
    expect(item.querySelector('input[type="checkbox"]')).not.toBeNull();
    expect(item).toHaveTextContent(/^\s*Review, 2 min ago: Deploy it\.$/);
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
  });

  it('draws the label between a closed code block and the code block under it', () => {
    const container = drawn('```\nlog\n```', '```\nlog\n```\n\n```\nretry()\n```');
    expect([...container.querySelectorAll('.anton-code-block')].map(card => card.getAttribute('data-line'))).toEqual(['1', '5']);
    expect(within(container).getByText('Review, 2 min ago:').closest('p')?.getAttribute('data-line')).toBe('4');
  });

  it('leaves a code sample intact when it contains an opening fence with an info string', () => {
    const sample = '```js\nretry()';
    const after = 'Goal\n\n```markdown\n' + sample + '\n```';
    const container = drawn('Goal', after);
    expect(container.querySelector('code')?.textContent?.trim()).toBe(sample);
    expect(within(container).getByText('Review, 2 min ago:').closest('p')?.nextElementSibling).toContainElement(container.querySelector('code'));
    expect(addedBlocks('Goal', after)[0].quote).toBe('```js');
  });

  it.each(['\r', '\r\n'])('keeps the label off the request with %j line ends', separator => {
    const before = 'Goal' + separator;
    const after = before + separator + '## Checks';
    const container = drawn(before, after);
    expect(container.querySelector('p[data-line="1"]')).toHaveTextContent(/^Goal$/);
    expect(within(container).getByText('Review, 2 min ago:').closest('p')?.nextElementSibling).toBe(container.querySelector('h2[data-line="3"]'));
    expect(addedBlocks(before, after)[0].quote).toBe('## Checks');
  });

  /* A label on the blank line under the person's paragraph or list item
     would run on into it, so the reader draws the label outside the
     Markdown, as a paragraph of its own right before the block, and the
     paragraph keeps its words and every block its line. */
  it.each([
    ["a code block under the person's paragraph", 'Retry the sync job.', '```\nretry()\n```'],
    ["a code block under the person's list item", '- Keep the timeout.', '```\nretry()\n```'],
    ["a lone heading under the person's paragraph", 'Retry the sync job.', '## Checks'],
    ["a lone heading under the person's list item", '- Keep the timeout.', '## Checks'],
  ])('draws the label right before %s', (_what, head, block) => {
    const container = drawn(head, head + '\n\n' + block);
    const before = render(<MarkdownContent text={head + '\n\n' + block} reader />).container;
    const label = within(container).getByText('Review, 2 min ago:');
    expect(label.tagName).toBe('STRONG');
    const paragraph = label.closest('p') as HTMLElement;
    expect(paragraph).toHaveTextContent(/^Review, 2 min ago:$/);
    expect(paragraph).not.toHaveAttribute('data-line');
    const target = container.querySelector('[data-line="3"]') as HTMLElement;
    expect(paragraph.nextElementSibling).toBe(target.closest('.markdown-content > *'));
    expect(blockLines(container)).toEqual(blockLines(before));
    expect(blockLines(container)[0]).toEqual(['1', head.replace(/^- /, '')]);
  });
});
