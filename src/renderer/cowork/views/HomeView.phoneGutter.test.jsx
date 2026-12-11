// ENG-5256: on a phone, Home's box was 80px narrower than the screen while the
// conversation's was 28px narrower, so it visibly widened when the first
// message opened the conversation. Both now use the same side gutters: 40px,
// and 14px under the phone breakpoint (`max-sm`, bound to PHONE_MAX). happy-dom
// does no layout, so this locks the utilities on both sides instead.
import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render } from '@testing-library/react';
import HomeView from './HomeView';

const PHONE_GUTTER = '3.5';
const WIDE_GUTTER = '10';

it('Home keeps the conversation dock\'s gutters: 40px, 14px on a phone', () => {
  const { container } = render(<HomeView activeTasks={[]} skipIntro serverOnline configReady />);
  const home = container.firstElementChild;
  expect(home).toHaveClass(`px-${WIDE_GUTTER}`, `max-sm:px-${PHONE_GUTTER}`);
});

it('the conversation dock still uses the gutters Home mirrors', () => {
  // The dock is in ChatView's markup; a change there must land on Home too.
  const chatView = readFileSync(resolve(process.cwd(), 'src/renderer/cowork/views/ChatView.jsx'), 'utf8');
  const dock = chatView.match(/className="chat-floating-composer [^"]*"/)?.[0] ?? '';
  expect(dock).toContain(`left-${WIDE_GUTTER} right-${WIDE_GUTTER}`);
  expect(dock).toContain(`max-sm:left-${PHONE_GUTTER} max-sm:right-${PHONE_GUTTER}`);
});
