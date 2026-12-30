import { useTranslation } from '../../../lib/i18n';
import { useClamp } from '../../hooks/useClamp';
import './new-session.css';

/* Three lines of the quote's 13px text at its 1.5 line height. */
const QUOTE_MAX_PX = 59;

/* The passage a session starts from, folded at three lines, in the box that
   starts it and in its first message. */
export function SessionQuote({ text }: { text: string }) {
  const { t } = useTranslation('chat');
  const { ref, clampProps, collapsed, overflowing, toggle } = useClamp(QUOTE_MAX_PX, text);
  return <blockquote className="factory-session-quote">
    <div ref={ref} {...clampProps}><p>{text}</p></div>
    {overflowing && <button type="button" className="text-clamp-more" aria-expanded={!collapsed} onClick={toggle}>
      {t(collapsed ? 'userTurn.showMore' : 'userTurn.showLess')}</button>}
  </blockquote>;
}
