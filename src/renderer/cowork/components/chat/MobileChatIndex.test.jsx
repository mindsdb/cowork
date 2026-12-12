import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { MobileChatIndex } from './MobileChatIndex';

it('indexes loaded prompts and artifacts and pauses follow before jumping', async () => {
  const pause = vi.fn();
  const ref = { current: null };
  render(<>
    <MobileChatIndex title="Launch" scrollRef={ref} pause={pause} scrollToBottom={vi.fn()} />
    <div ref={ref}>
      <div data-turn-id="one"><div className="user-turn-bubble">Build a dashboard</div></div>
      <div className="chat-artifact-card"><div className="chat-artifact-card__text"><button>Sales</button></div></div>
    </div>
  </>);
  const box = ref.current;
  box.scrollTo = vi.fn();
  box.lastElementChild.getBoundingClientRect = () => ({ top: 600 });
  fireEvent.click(screen.getByRole('button', { name: /Launch/ }));
  const sheet = within(await screen.findByRole('dialog'));
  expect(sheet.getByRole('button', { name: 'Build a dashboard' })).toBeInTheDocument();
  fireEvent.click(sheet.getByRole('button', { name: 'Sales' }));
  expect(pause).toHaveBeenCalledOnce();
  expect(box.scrollTo).toHaveBeenCalledWith({ top: 584, behavior: 'auto' });
});
