// Shown before copying a link only its owner can open (Web, Only me): anyone
// it is sent to is asked to sign in and then refused. "Choose who" opens
// the Share dialog; "Copy for myself" copies it anyway.

import { useEffect, useRef } from 'react';
import { Button } from '../../ui';
import { useTranslation } from '../../../../lib/i18n';

export const COPY_WARNING_CHOICE = Object.freeze({
  CHOOSE_WHO: 'choose_who',
  COPY_FOR_MYSELF: 'copy_for_myself',
  DISMISSED: 'dismissed',
});

type OwnerOnlyCopyWarningProps = { onChooseWho: () => void; onCopyForMyself: () => void };

export function OwnerOnlyCopyWarning({ onChooseWho, onCopyForMyself }: OwnerOnlyCopyWarningProps) {
  const { t } = useTranslation('artifacts');
  const chooseRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { chooseRef.current?.focus(); }, []);
  return (
    <div role="alertdialog" aria-labelledby="owner-only-copy-title" aria-describedby="owner-only-copy-body"
      data-testid="owner-only-copy-warning" className="flex flex-col gap-3 p-4">
      <span id="owner-only-copy-title" className="font-body font-semibold text-sm text-ink">{t('publish.copyWarning.title')}</span>
      <p id="owner-only-copy-body" className="m-0 font-body text-13 leading-normal text-ink-2">{t('publish.copyWarning.body')}</p>
      <div className="flex justify-end gap-2">
        <Button onClick={onCopyForMyself}>{t('publish.copyWarning.copyForMyself')}</Button>
        <Button ref={chooseRef} variant="primary" onClick={onChooseWho}>{t('publish.copyWarning.chooseWho')}</Button>
      </div>
    </div>
  );
}
