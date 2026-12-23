// "+ N more" / "Show less" under a capped rail list. Rail sections don't
// scroll inside themselves (the rail scrolls as a whole), so a long list is
// shortened here instead.
//
// `hiddenCount` is how many rows the collapsed list leaves out; with none,
// there is nothing to show or collapse, and the control draws nothing.

import Button from '../ui/Button';
import { useTranslation } from '../../../lib/i18n';

export function RailShowMore({ hiddenCount, expanded, onToggle }) {
  const { t } = useTranslation('shell');
  if (hiddenCount <= 0) return null;
  return (
    <Button variant="link" size="xxs"
      aria-expanded={expanded}
      onClick={onToggle}
      className="ml-1 mt-1 self-start"
    >
      {expanded ? t('rail.showMore.less') : t('rail.showMore.more', { count: hiddenCount })}
    </Button>
  );
}
