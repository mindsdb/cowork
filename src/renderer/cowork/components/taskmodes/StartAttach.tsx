import type { TaskModeStart } from './taskModes';
import { useRef } from 'react';
import Ico from '../Icons';
import Button from '../ui/Button';
import { useTranslation } from '../../../lib/i18n';

type StartAttachProps = {
  start: Required<Pick<TaskModeStart, 'icon' | 'attach'>>;
  onAttachFiles?: (files: FileList) => void;
  disabled?: boolean;
};

/**
 * The attach area a use case's start puts first in Home's box ("Attach your
 * deck"), drawn by the box itself, so `onAttachFiles` is the box's own
 * attach and a chosen file is attached the same way. Nothing is sent.
 */
export default function StartAttach({ start, onAttachFiles, disabled = false }: StartAttachProps) {
  const { t } = useTranslation('chat');
  const fileRef = useRef<HTMLInputElement>(null);
  const glyph = Ico[start.icon] ?? Ico.attach;
  return (
    <div
      role="group"
      aria-label={start.attach.title}
      data-testid="start-attach"
      className="mx-2.5 mt-2.5 flex items-center gap-3 rounded-card-row border border-dashed border-[color-mix(in_srgb,var(--accent)_40%,transparent)] bg-[color-mix(in_srgb,var(--accent)_6%,transparent)] p-3"
    >
      <span aria-hidden="true" className="inline-grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-[color-mix(in_srgb,var(--accent)_12%,transparent)] text-accent">
        {glyph(20)}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm font-semibold text-ink">{start.attach.title}</span>
        <span className="text-sm text-ink-3">{start.attach.hint}</span>
      </span>
      <Button variant="primary" size="sm" disabled={disabled} onClick={() => fileRef.current?.click()}>
        {t('taskModes.chooseFile')}
      </Button>
      <input
        ref={fileRef}
        type="file"
        multiple
        hidden
        accept={start.attach.accept}
        data-testid="start-attach-input"
        onChange={(e) => {
          if (e.target.files?.length) onAttachFiles?.(e.target.files);
          e.target.value = '';
        }}
      />
    </div>
  );
}
