/* Adapted from PWA UI BottomSheet.
MIT License

Copyright (c) 2026 PWA UI contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
import { useState, type RefObject } from 'react';
import { Drawer } from '@base-ui/react/drawer';
import { ChevronDown, File, MessageSquare, X } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { snippetOf } from './TurnMinimap';

function entriesFor(box: HTMLElement | null) {
  if (!box) return [];
  // Only rendered turns are addressable. Never read inside an artifact.
  return Array.from(box.querySelectorAll<HTMLElement>('[data-turn-id], .chat-artifact-card')).map(node => {
    const artifact = node.classList.contains('chat-artifact-card');
    const label = node.querySelector(artifact ? '.chat-artifact-card__text > button' : '.user-turn-bubble');
    return { node, artifact, text: snippetOf(label?.textContent || '') };
  });
}

interface IndexProps {
  title: string;
  scrollRef: RefObject<HTMLElement | null>;
  pause: () => void;
  scrollToBottom: (behavior: ScrollBehavior) => void;
}

export function MobileChatIndex({ title, scrollRef, pause, scrollToBottom }: IndexProps) {
  const { t } = useTranslation('chat');
  const [entries, setEntries] = useState<ReturnType<typeof entriesFor>>([]);
  const jump = (node: HTMLElement) => {
    const box = scrollRef.current;
    if (!box?.contains(node)) return;
    pause();
    const top = node.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    box.scrollTo({ top: Math.max(0, top - 16), behavior: 'auto' });
  };
  return (
    <Drawer.Root swipeDirection="down" onOpenChange={open => {
      if (open) setEntries(entriesFor(scrollRef.current));
    }} onOpenChangeComplete={open => { if (!open) setEntries([]); }}>
      <Drawer.Trigger className="mobile-index-trigger" aria-label={title + ', ' + t('minimap.ariaLabel')}>
        <span className="truncate">{title}</span><ChevronDown size={14} />
      </Drawer.Trigger>
      <Drawer.Portal>
        <Drawer.Backdrop className="mobile-index-backdrop" />
        <Drawer.Viewport className="mobile-index-viewport">
          <Drawer.Popup className="mobile-index-sheet">
            <div className="mobile-index-grip" aria-hidden="true" />
            <div className="flex items-center justify-between gap-2">
              <Drawer.Title className="m-0 text-base font-semibold truncate">{title}</Drawer.Title>
              <Drawer.Close aria-label={t('artifacts:header.close')}><X size={17} /></Drawer.Close>
            </div>
            <Drawer.Content className="min-h-0 overflow-y-auto overscroll-contain">
              {entries.map(({ node, artifact, text }, i) => (
                <Drawer.Close key={i} onClick={() => jump(node)}>
                  {artifact ? <File size={16} className="text-accent" /> : <MessageSquare size={16} />}
                  <span>{text || t('minimap.message')}</span>
                </Drawer.Close>
              ))}
              <Drawer.Close onClick={() => scrollToBottom('auto')}>
                <ChevronDown size={16} />{t('scroller.scrollToLatest')}
              </Drawer.Close>
            </Drawer.Content>
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
