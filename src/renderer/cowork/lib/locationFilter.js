// The Location facet in a page's Filter menu (ENG-4938): show everything, only
// what is on this computer, or only what is in the person's Cowork Cloud. One
// hook so Projects, Scheduled Tasks, Artifacts and Connect Apps and Data ask
// it the same way, inside the Filter button they already have.
//
// Each page remembers its own choice for this viewer. Browser storage can be
// blocked or empty, so every read and write is guarded and the page falls
// back to showing everything.
import { useState } from 'react';
import { useTranslation } from '../../lib/i18n';
import { isCloudItem } from './cloudItems';

export const LOCATION_FILTER = Object.freeze({ ALL: 'all', LOCAL: 'local', CLOUD: 'cloud' });
const VALUES = new Set(Object.values(LOCATION_FILTER));
const storageKey = (page) => `anton:location-filter:${page}`;

function readChoice(page) {
  try {
    const value = window.localStorage.getItem(storageKey(page));
    return VALUES.has(value) ? value : LOCATION_FILTER.ALL;
  } catch {
    return LOCATION_FILTER.ALL;
  }
}

function writeChoice(page, value) {
  try {
    if (value === LOCATION_FILTER.ALL) window.localStorage.removeItem(storageKey(page));
    else window.localStorage.setItem(storageKey(page), value);
  } catch {
    // Not remembered; the page still filters.
  }
}

/** Whether `item` shows under `value`. */
export function matchesLocation(item, value) {
  if (value === LOCATION_FILTER.CLOUD) return isCloudItem(item);
  if (value === LOCATION_FILTER.LOCAL) return !isCloudItem(item);
  return true;
}

/**
 * The Location facet for `page`. `enabled` is whether the page has a cloud
 * part at all (desktop, a cloud there); without one there is no facet and
 * everything shows.
 *
 * Returns { value, facet, matches, showsCloud, showsLocal, reset }:
 * `facet` goes in the page's FilterMenu list (false when off), `matches`
 * filters its items, and `showsCloud` says whether its cloud notices belong
 * on screen.
 */
export function useLocationFilter(page, enabled) {
  const { t } = useTranslation('app');
  const [stored, setStored] = useState(() => readChoice(page));
  const value = enabled ? stored : LOCATION_FILTER.ALL;
  const onChange = (next) => {
    setStored(next);
    writeChoice(page, next);
  };
  return {
    value,
    facet: enabled && {
      id: 'location',
      label: t('cloud.filter.label'),
      value,
      allValue: LOCATION_FILTER.ALL,
      onChange,
      options: [
        { value: LOCATION_FILTER.ALL, label: t('cloud.filter.all') },
        { value: LOCATION_FILTER.LOCAL, label: t('cloud.filter.local') },
        { value: LOCATION_FILTER.CLOUD, label: t('cloud.filter.cloud') },
      ],
    },
    matches: (item) => matchesLocation(item, value),
    showsCloud: value !== LOCATION_FILTER.LOCAL,
    showsLocal: value !== LOCATION_FILTER.CLOUD,
    reset: () => onChange(LOCATION_FILTER.ALL),
  };
}
