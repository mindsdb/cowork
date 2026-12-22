// A queued item's row reuses the code composer's PromptQueue classes, whose
// words keep one line (code.css). In a narrow Terminal foot that one line
// widened the items' grid column past the bar, and the item's buttons sat off
// screen. happy-dom does no layout, so lock the source invariant: the queue's
// one column can't grow past the bar, its words wrap, and the code composer's
// own queue keeps its one line.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { FACTORY_TERMINAL_LINE_HEIGHT } from '../../terminal/terminalFont';

// Strip comments so a prose mention of a property can't satisfy a match.
function readCss(path: string): string {
  return readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
}

/* The declarations of the rule for exactly `<selector> {`, by property. */
function declarations(css: string, selector: string): Map<string, string> {
  const at = css.indexOf(`${selector} {`);
  expect(at, `${selector} not found`).toBeGreaterThanOrEqual(0);
  const body = css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at));
  return new Map(body.split(';').map(part => part.split(':').map(piece => piece.trim())).filter(pair => pair.length === 2 && pair[0])
    .map(([property, value]) => [property, value] as [string, string]));
}

const queue = readCss('src/renderer/cowork/factory/queue/send-queue.css');
const code = readCss('src/renderer/cowork/code/code.css');
const globals = readCss('src/renderer/cowork/styles/globals.css');
const workItem = readCss('src/renderer/cowork/factory/inbox/work-item-session.css');

describe('a queued item’s row in a narrow bar', () => {
  it('keeps the items’ one column inside the bar', () => {
    const items = declarations(queue, '.factory-send-queue__items');
    expect(items.get('display')).toBe('grid');
    expect(items.get('grid-template-columns')).toBe('minmax(0, 1fr)');
    expect(items.get('min-width')).toBe('0');
  });

  it('wraps the item’s words, up to three lines', () => {
    const words = declarations(queue, '.factory-send-queue .code-prompt-queue__item p');
    expect(words.get('white-space')).toBe('normal');
    expect(words.get('overflow-wrap')).toBe('anywhere');
    expect(words.get('display')).toBe('-webkit-box');
    expect(words.get('-webkit-box-orient')).toBe('vertical');
    expect(words.get('-webkit-line-clamp')).toBe('3');
  });

  /* Three wrapped items took about 438 px of Build's 401 px-wide Terminal
     foot and left the Terminal a few pixels. At the Terminal's foot, whose
     panel has a set height, the bar takes at most 40% of it, and its
     content scrolls inside it. The bar itself takes no cap: in the
     coordinator panel's footer, whose height follows its content, a
     percentage would shrink the bar and leave the footer's space empty. */
  it('caps the bar at the Terminal’s foot alone, and scrolls its content inside it', () => {
    const terminal = declarations(queue, '.factory-send-queue--terminal');
    expect(terminal.get('max-height')).toBe('40%');
    expect(terminal.get('overflow-y')).toBe('auto');
    expect(terminal.get('overscroll-behavior')).toBe('contain');
    const panel = declarations(queue, '.factory-send-queue--panel');
    expect(panel.get('max-height')).toBe('30vh');
    expect(panel.get('overflow-y')).toBe('auto');
    const chat = declarations(queue, '.factory-send-queue--chat');
    expect(chat.get('max-height')).toBe('30vh');
    expect(chat.get('overflow-y')).toBe('auto');
    expect(declarations(queue, '.factory-send-queue').has('max-height')).toBe(false);
  });

  it('leaves the code composer’s own queue on one line', () => {
    const words = declarations(code, '.code-prompt-queue__item p');
    expect(words.get('white-space')).toBe('nowrap');
    expect(words.get('text-overflow')).toBe('ellipsis');
  });
});

/* An agent's tab stacks its line, its open and answered cards, its Terminal
   and the queue bar in one column. Four answered cards once left the
   Terminal 3 rows tall, the input box's top rule went off the screen, and a
   queued send held until the window grew. The screen check reads every
   recorded Claude Code state from its bottom eight rows (claude-screen.ts):
   the box's two rules and glyph row, a footer of up to three rows, and the
   status row and blank row over the box, or a teammate list under the
   footer. The floor stops there, so the queue bar keeps room for its
   buttons. */
describe('the Terminal’s least height in an agent’s tab', () => {
  const agent = readCss('src/renderer/cowork/factory/agent/agent-page.css');
  /* The tab's two least heights, as custom properties. */
  const tab = () => declarations(agent, '.factory-agent-tab');
  const ROWS = 8;
  /* xterm's row: JetBrains Mono's 17 px line at 13 px, times the line
     height, rounded up (terminalFont.ts). */
  const ROW_PX = Math.ceil(17 * FACTORY_TERMINAL_LINE_HEIGHT);

  it('keeps eight rows inside xterm’s padding and the box’s border', () => {
    expect(tab().get('--factory-agent-terminal-min')).toBe(`calc(${ROWS} * ${ROW_PX}px + 2 * 14px + 2px)`);
    expect(declarations(agent, '.factory-agent__terminal .xterm').get('padding')).toBe('14px 16px');
    expect(declarations(agent, '.factory-agent__terminal').get('border')).toBe('1px solid var(--line)');
  });

  /* A flex basis of 0 sizes the Terminal from the room around it, not from
     the rows xterm drew last. */
  it('sizes the Terminal from the room the bar leaves, never under its least height', () => {
    const box = declarations(agent, '.factory-agent__terminal');
    expect(box.get('flex')).toBe('1 1 0');
    expect(box.get('min-height')).toBe('var(--factory-agent-terminal-min)');
    expect(box.get('margin')).toBe('0 22px 18px');
    const frame = declarations(agent, '.factory-agent__terminal-frame');
    expect(frame.get('flex')).toBe('1 1 0');
    expect(frame.get('min-height')).toBe('calc(var(--factory-agent-terminal-min) + 18px)');
  });

  /* The panel's floor counts its pt-3 top padding, the box's bottom margin,
     and the bar's mt-2 and mb-2 (FactoryAgentTab.test.tsx checks those
     classes). Five answered cards once left the bar its first row alone,
     46 px, and the first item's buttons sat under the bar's foot. */
  it('holds the Terminal’s panel at that height, and at the first queued item’s words and buttons too while a bar shows', () => {
    /* Only a panel that holds the Terminal keeps a floor. */
    const panel = declarations(agent, '.factory-agent-tab__terminal-panel:has(.factory-agent__terminal)');
    expect(panel.get('min-height'))
      .toBe('calc(0.75rem + var(--factory-agent-terminal-min) + 18px + var(--factory-agent-queue-room) + var(--factory-agent-lines-room))');
    expect(panel.get('--factory-agent-queue-room')).toBe('0px');
    expect(panel.get('--factory-agent-lines-room')).toBe('0px');
    /* The rules that set the rooms share the floor's specificity, so they
       come after it. */
    const floorAt = agent.indexOf('.factory-agent-tab__terminal-panel:has(.factory-agent__terminal) {');
    expect(agent.indexOf('.factory-agent-tab__terminal-panel:has(> .factory-send-queue--terminal) {')).toBeGreaterThan(floorAt);
    expect(agent.indexOf('.factory-agent-tab__terminal-panel:has(> .factory-agent__lines) {')).toBeGreaterThan(floorAt);
    expect(declarations(agent, '.factory-agent-tab__terminal-panel:has(> .factory-send-queue--terminal)').get('--factory-agent-queue-room'))
      .toBe('calc(1rem + var(--factory-agent-queue-min))');
    /* The first item whole: three lines of words, the item's 10 px gap and
       its 28 px button row, which wraps under the words at a Terminal's
       usual width, then its reason line and its Send now line, each one
       line at the body's 1.5 line height, inside the bar's padding and
       border. A held item whose words wrap to three lines shows why it
       waits with no scrolling. */
    expect(tab().get('--factory-agent-queue-min'))
      .toBe('calc(3 * 1.5 * 12.5px + 10px + 28px + 1.5 * 12px + 1.5 * 11.5px + 2 * 8px + 2px)');
    expect(declarations(queue, '.factory-send-queue').get('font-size')).toBe('12.5px');
    expect(declarations(queue, '.factory-send-queue__line').get('font-size')).toBe('12px');
    expect(declarations(queue, '.factory-send-queue__off').get('font-size')).toBe('11.5px');
    /* The page's own body rule, at the start of a line, not a rule whose
       selector ends in `body`, such as `.modal-body`. */
    expect(declarations(globals, '\nbody').get('line-height')).toBe('1.5');
    const item = declarations(queue, '.factory-send-queue .code-prompt-queue__item');
    expect(item.get('min-height')).toBe('28px');
    expect(item.get('gap')).toBe('10px');
    expect(item.get('flex-wrap')).toBe('wrap');
    expect(declarations(globals, '.btn.sm').get('height')).toBe('28px');
    expect(declarations(queue, '.factory-send-queue').get('padding')).toBe('8px 12px');
    expect(declarations(queue, '.factory-send-queue').get('border')).toBe('1px dashed var(--line-2)');
  });

  /* The setup script's output once pushed the Terminal's last rows and the
     bar past the pane's foot, since the floor counted none of it. */
  it('lets the setup output and a Codex tab’s lines give way, down to their padding', () => {
    expect(declarations(agent, '.factory-agent__lines').get('padding')).toBe('8px 22px');
    expect(declarations(agent, '.factory-agent-tab__terminal-panel:has(> .factory-agent__lines)').get('--factory-agent-lines-room'))
      .toBe('16px');
    const lines = declarations(agent, '.factory-agent-tab__terminal-panel > .factory-agent__lines');
    expect(lines.get('min-height')).toBe('0');
    expect(lines.get('overflow-y')).toBe('auto');
  });

  it('lets the cards and the queue bar give way, each scrolling inside its cap', () => {
    const cards = declarations(agent, '.factory-agent-tab__cards');
    expect(cards.get('min-height')).toBe('0');
    expect(cards.get('max-height')).toBe('45%');
    expect(cards.get('overflow-y')).toBe('auto');
    /* The bar gives way down to that floor, or to its own content where that
       is shorter, so a bar whose item fits one line in a wide tab keeps no
       empty room under it. */
    const bar = declarations(queue, '.factory-send-queue--terminal');
    expect(bar.get('min-height')).toBe('calc-size(max-content, min(size, var(--factory-agent-queue-min)))');
    expect(bar.get('max-height')).toBe('40%');
    expect(bar.get('overflow-y')).toBe('auto');
  });

  /* On a work item's page the bar sits in the session's foot, which caps
     itself at 40% and scrolls. The bar's own 40% then resolved against the
     foot, so a held item's reason line sat below a scroll, and the floor's
     variable was unset there. */
  it('keeps the first item’s reason line in view at the foot of a work item’s Terminal', () => {
    const session = declarations(workItem, '.factory-wi-session');
    expect(session.get('--factory-agent-queue-min')).toBe(tab().get('--factory-agent-queue-min'));
    expect(session.get('--factory-agent-terminal-min')).toBe(tab().get('--factory-agent-terminal-min'));
    const foot = declarations(workItem, '.factory-wi-session__foot');
    expect(foot.get('max-height')).toBe('40%');
    expect(foot.get('overflow-y')).toBe('auto');
    expect(declarations(workItem, '.factory-wi-session__foot:has(> .factory-send-queue--terminal)').get('min-height'))
      .toBe('calc-size(max-content, min(size, var(--factory-agent-queue-min)))');
    const bar = declarations(workItem, '.factory-wi-session__foot > .factory-send-queue--terminal');
    expect(bar.get('max-height')).toBe('none');
    expect(bar.get('overflow-y')).toBe('visible');
  });
});
