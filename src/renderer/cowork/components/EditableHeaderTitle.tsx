// A header's name that renames in place: a click turns it into a field with
// its text selected; Enter or leaving the field renames, Escape puts the name
// back without closing what the header sits in.
import Button from './ui/Button';
import { useCallback, useRef, useState } from 'react';

type EditableHeaderTitleProps = {
  title: string;
  onRename?: ((value: string) => void) | null;
  renameLabel: string;
  fieldLabel: string;
  className?: string;
  editableClassName?: string;
  inputClassName?: string;
  maxLength?: number;
};

export default function EditableHeaderTitle({
  title, onRename, renameLabel, fieldLabel, className = '', editableClassName = '', inputClassName = '', maxLength,
}: EditableHeaderTitleProps) {
  // The name the field opened with, null while it is closed: left as it was,
  // the field renames nothing, even if someone else renamed it meanwhile.
  const [openedWith, setOpenedWith] = useState<string | null>(null);
  // Edit rights gone close the field without a blur: forget the opened name
  // during render, so the field does not reopen by itself when they return.
  if (!onRename && openedWith !== null) setOpenedWith(null);
  const editing = openedWith !== null;
  // Enter or Escape gives the focus back to the name; a click elsewhere keeps it there.
  const refocus = useRef(false);
  // A stable callback ref runs once per mount: the field takes the focus as it opens.
  const focusOnOpen = useCallback((el: HTMLInputElement | null) => { el?.focus(); }, []);

  if (!onRename) return <span className={className} title={title}>{title}</span>;
  if (editing) {
    return (
      <input /* ds-ignore: inline rename that takes the header's own type and size */
        ref={focusOnOpen}
        className={`${className} ${inputClassName}`.trim()}
        defaultValue={title}
        maxLength={maxLength}
        aria-label={fieldLabel}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={(e) => {
          setOpenedWith(null);
          const next = e.currentTarget.value.trim();
          // A name can't be emptied: the old one comes back.
          if (next && next !== openedWith && next !== title) onRename(next);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key !== 'Enter' && e.key !== 'Escape') return;
          e.preventDefault();
          e.stopPropagation();
          if (e.key === 'Escape') e.currentTarget.value = openedWith;
          refocus.current = true;
          e.currentTarget.blur();
        }}
      />
    );
  }
  return (
    <Button
      ref={(el) => {
        if (!el || !refocus.current) return;
        refocus.current = false;
        el.focus();
      }}
      variant="inline-edit"
      className={`${className} ${editableClassName}`.trim()}
      title={title}
      aria-label={renameLabel}
      onClick={() => setOpenedWith(title)}
    >
      {title}
    </Button>
  );
}
