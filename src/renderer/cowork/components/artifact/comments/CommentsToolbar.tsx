// Comments' Navigate / Comment switch (ENG-4383), Live edit's twin: a pill
// floating at the bottom centre of the artifact. Navigate leaves the page
// working, with the pins on it; Comment turns a click on the page into a
// new comment there (⌥ picks the container). It stays on the artifact, not
// in the inbox (ENG-4455): it is about the page, and the inbox covers the page
// on narrow screens. Comments are left with the Comments tab on the panel rail
// or the inbox's close, so the pill has nothing else.

import Ico from '../../Icons';
import { ModeSwitch } from '../ModeSwitch';
import { useTranslation } from '../../../../lib/i18n';

type CommentsToolbarProps = { mode: boolean; onChangeMode: (on: boolean) => void };

export function CommentsToolbar({
  mode,           // comment-placement mode, as the renderer holds it
  onChangeMode,   // (on: boolean) => void
}: CommentsToolbarProps) {
  const { t } = useTranslation('artifacts');
  return (
    <ModeSwitch
      ariaLabel={t('comments.toolbar.ariaLabel')}
      className="artifact-comments-mode-switch"
      value={mode ? 'comment' : 'navigate'}
      onChange={(value) => onChangeMode(value === 'comment')}
      options={[
        { value: 'navigate', icon: Ico.pointer(14), label: t('comments.toolbar.navigate'), hint: t('comments.toolbar.navigateHint') },
        { value: 'comment', icon: Ico.chats(14), label: t('comments.toolbar.commentLabel'), hint: t('comments.toolbar.comment') },
      ]}
    />
  );
}
