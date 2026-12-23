// The doc's appearance settings, in the side panel beside the page: the themes
// as tiles (built-in, then the person's saved ones), up to four in a row, then
// the doc's own font, colours, page width and tab position. It is the pane's chrome, in the app's look.
// Every change is one set_theme op through `onApply`; a colour being picked is
// only drawn (`onPreview`) until the picker commits it. A saved theme changed in
// the doc keeps its name: Save under that name overwrites it, under another
// makes a new one.
import { memo, useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Button, Tooltip } from '../ui';
import { Icon } from '../ui/Icon';
import { Input } from '../ui/Input';
import { ToggleGroup } from '../ui/ToggleGroup';
import { ConfirmModal } from '../ConfirmModal';
import { useTranslation } from '../../../lib/i18n';
import {
  BUILTIN_THEMES, CUSTOM_NAME, DEFAULT_THEME, FONTS, NAME_MAX, SAVED_THEMES_LIMIT, TAB_POSITIONS, WIDTH_PRESETS,
  changedTheme, lowContrast, nameKey, nameProblem, sameTheme, selectedTileKey, sourceTheme, themeParams,
} from './docTheme';
import { FONT_STACKS } from './docThemeStyle';
import { loadDocThemes, overwriteDocTheme, removeDocTheme, saveDocTheme, useDocThemes } from './docThemesStore';
import './appearancePanel.css';

const BUILTIN_TILES = BUILTIN_THEMES.map((theme) => ({ key: `builtin:${theme.name}`, theme, builtin: true }));
// The server's `detail.code` for a refused /doc-themes request, each with its own words here.
const ERROR_CODES = new Set(['name_taken', 'name_reserved', 'limit_reached', 'no_person', 'not_found', 'invalid_theme']);

/** One colour of the theme: a swatch over the native colour picker. */
function ColourField({ label, value, autoLabel, disabled, autoValue, onPreview, onCommit, onDone }) {
  const ref = useRef(null);
  // Left alone while picking; only a new value from the doc moves it.
  useEffect(() => {
    if (ref.current && value) ref.current.value = value;
  }, [value]);
  // `input` fires while picking and only draws; `change` (picked, or the picker
  // closed) sends one op. React's onChange fires on `input`, so native listeners,
  // bound once and calling the latest handlers.
  const draw = useEffectEvent(() => onPreview(ref.current.value));
  const send = useEffectEvent(() => onCommit(ref.current.value));
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const onInput = () => draw();
    const onChange = () => send();
    el.addEventListener('input', onInput);
    el.addEventListener('change', onChange);
    return () => {
      el.removeEventListener('input', onInput);
      el.removeEventListener('change', onChange);
    };
  }, []);
  return (
    <label className="doc-appearance__colour">
      <span className="doc-appearance__swatch" data-auto={value ? undefined : 'true'} style={value ? { background: value } : undefined}>
        <input /* ds-ignore: a colour input takes only a hex value */ ref={ref} type="color" aria-label={label} defaultValue={value || '#000000'} disabled={disabled}
          // Auto opens the picker on the colour the page shows now.
          onFocus={(e) => { if (!value) e.currentTarget.value = autoValue(); }}
          onBlur={() => { onPreview(null); onDone(); }} />
      </span>
      <span className="doc-appearance__colour-text">
        <span className="doc-appearance__label">{label}</span>
        <span className="doc-appearance__value">{value || autoLabel}</span>
      </span>
    </label>
  );
}

function AppearancePanel({ theme, disabled = false, onApply, onPreview, autoColours, onError, onClose }) {
  const { t } = useTranslation('docs');
  const saved = useDocThemes(true);
  const tiles = [...BUILTIN_TILES, ...saved.themes.map((s) => ({ key: s.id, id: s.id, theme: themeParams(s) }))];
  const selectedKey = selectedTileKey(theme, tiles);
  const selected = tiles.find((tile) => tile.key === selectedKey) || null;
  const current = theme || DEFAULT_THEME;
  const tileName = (tile) => (tile.builtin ? t(`appearance.builtin.${tile.theme.name.toLowerCase()}`) : tile.theme.name);

  // The saved theme the doc's theme changes, once its values are no tile's.
  const source = selected ? null : sourceTheme(theme, saved.themes);

  // The Name field holds what the person types until the doc's theme is named
  // anew or takes a tile's look (a tile picked, a theme saved); typing sends nothing.
  const baseName = selected ? tileName(selected) : (!theme || theme.name === CUSTOM_NAME ? '' : theme.name);
  const base = `${!!selected}:${baseName}`;
  const [typed, setTyped] = useState({ base, value: baseName });
  if (typed.base !== base) setTyped({ base, value: baseName });
  const name = typed.base === base ? typed.value : baseName;
  // The source's own name is free to it: saving under it overwrites the source.
  const problem = selected ? null : nameProblem(name, saved.themes.filter((s) => s !== source));
  const overwrites = !!source && nameKey(name) === nameKey(source.name);
  const [busy, setBusy] = useState(false);
  // While saving or deleting too: a change made then would be lost to the saved values.
  const off = disabled || busy;
  const [confirming, setConfirming] = useState(false);
  const nameId = useId();
  // Save and Delete go off while they run and drop the focus. Put back in the
  // panel, the keys (the doc's Cmd+Z among them) still reach the pane.
  const panelRef = useRef(null);
  const wasBusy = useRef(false);
  useEffect(() => {
    const ended = wasBusy.current && !busy;
    wasBusy.current = busy;
    const at = document.activeElement;
    if (!ended || (at && at !== document.body && !at.disabled)) return;
    const el = panelRef.current?.querySelector('.doc-appearance__tile[aria-pressed="true"]') || document.getElementById(nameId);
    el?.focus({ preventScroll: true });
  }, [busy, nameId]);

  // Auto's colours are read once per picker use, not per `input` event of a
  // drag: reading them forces a style recalculation.
  const autoPair = useRef(null);
  const auto = () => (autoPair.current ??= autoColours());
  const edit = (patch) => changedTheme(theme, patch, { builtin: !!selected?.builtin, auto });
  const change = (patch) => {
    const next = edit(patch);
    if (next) onApply(next);
  };
  const colourField = (which, label) => (
    <ColourField label={label} value={current[which]} autoLabel={t('appearance.auto')} disabled={off}
      autoValue={() => auto()[which]}
      onPreview={(value) => onPreview(value === null ? null : edit({ [which]: value }))}
      onCommit={(value) => change({ [which]: value })}
      onDone={() => { autoPair.current = null; }} />
  );

  // A known refusal in the app's language; an unknown one in the server's
  // words. Errors without a server reply (network, client-side) are not shown raw.
  const failure = (e, fallback) => {
    if (ERROR_CODES.has(e?.code)) return t(`appearance.errors.${e.code}`, { limit: SAVED_THEMES_LIMIT });
    return (e?.status && e.message) || t(fallback);
  };
  const save = async () => {
    setBusy(true);
    try {
      const next = { ...themeParams(current), name: name.trim() };
      const made = await (overwrites ? overwriteDocTheme(source.id, next) : saveDocTheme(next));
      // Overwritten under its own name, the doc already holds these values.
      if (!sameTheme(made, theme)) await onApply(themeParams(made));
    } catch (e) {
      onError(failure(e, 'appearance.saveFailed'));
      // Saved under this name, or deleted, elsewhere: show the list as it is now,
      // so the Name field says so, or the next Save makes the theme anew.
      if (e?.code === 'name_taken' || e?.code === 'not_found') loadDocThemes({ force: true });
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    const id = selected?.id;
    setConfirming(false);
    if (!id) return;
    setBusy(true);
    try {
      await removeDocTheme(id);
    } catch (e) {
      onError(failure(e, 'appearance.deleteFailed'));
      // Deleted elsewhere (another window or device): show the list as it is now.
      if (e?.code === 'not_found') loadDocThemes({ force: true });
    } finally {
      setBusy(false);
    }
  };

  const canSave = !off && !selected && saved.status === 'ready' && !problem;
  const canDelete = !off && !!selected?.id;
  // Not while saving: the list holds the new name before the doc is on its tile.
  const hint = busy ? null
    : problem === 'reserved' ? t('appearance.nameReserved') : problem === 'taken' ? t('appearance.nameTaken') : null;
  // Overwriting cannot be undone, so the field says it before Save does it.
  const replaces = !hint && canSave && overwrites ? t('appearance.replaces', { name: source.name }) : null;
  const width = Object.keys(WIDTH_PRESETS).find((key) => WIDTH_PRESETS[key] === current.pageWidth) ?? '';

  return (
    <section ref={panelRef} className="doc-appearance" aria-label={t('appearance.bar')}>
      <div className="doc-appearance__head">
        <span className="doc-appearance__title">{t('appearance.button')}</span>
        <Tooltip content={t('appearance.close')}>
          <Button variant="subtle" size="sm" icon className="doc-iconbtn" aria-label={t('appearance.close')} onClick={onClose}>
            <Icon of={X} size={16} />
          </Button>
        </Tooltip>
      </div>
      <div className="doc-appearance__caption">{t('appearance.themes')}</div>
      <div className="doc-appearance__tiles" role="group" aria-label={t('appearance.themes')}>
        {tiles.map((tile) => (
          <Button key={tile.key} variant="preview" className="doc-appearance__tile" aria-label={tileName(tile)}
            aria-pressed={tile.key === selectedKey} disabled={off}
            style={{
              fontFamily: FONT_STACKS[tile.theme.font],
              ...(tile.theme.text ? { background: tile.theme.background, color: tile.theme.text } : {}),
            }}
            onClick={() => {
              if (tile.key !== selectedKey) onApply(tile.theme === DEFAULT_THEME ? null : themeParams(tile.theme));
            }}>
            <span className="doc-appearance__sample" aria-hidden="true">{t('appearance.sample')}</span>
            <span className="doc-appearance__tile-name" aria-hidden="true">{tileName(tile)}</span>
          </Button>
        ))}
      </div>
      <hr className="doc-appearance__divider" />
      <div className="doc-appearance__controls">
        <div className="doc-appearance__control">
          <span className="doc-appearance__label">{t('appearance.font.label')}</span>
          <ToggleGroup size="sm" aria-label={t('appearance.font.label')} disabled={off} value={current.font}
            onValueChange={(font) => change({ font })}
            options={FONTS.map((font) => ({ value: font, label: t(`appearance.font.${font}`) }))} />
        </div>
        <div className="doc-appearance__colours">
          {colourField('text', t('appearance.textColor'))}
          {colourField('background', t('appearance.background'))}
        </div>
        {lowContrast(current) && <p className="doc-appearance__hint">{t('appearance.lowContrast')}</p>}
        <div className="doc-appearance__control">
          <span className="doc-appearance__label">{t('appearance.width.label')}</span>
          <ToggleGroup size="sm" aria-label={t('appearance.width.label')} disabled={off} value={width}
            onValueChange={(key) => change({ pageWidth: WIDTH_PRESETS[key] })}
            options={Object.keys(WIDTH_PRESETS).map((key) => ({ value: key, label: t(`appearance.width.${key}`) }))} />
        </div>
        <div className="doc-appearance__control">
          <span className="doc-appearance__label">{t('appearance.tabs.label')}</span>
          <ToggleGroup size="sm" aria-label={t('appearance.tabs.label')} disabled={off} value={current.tabs}
            onValueChange={(tabs) => change({ tabs })}
            options={TAB_POSITIONS.map((side) => ({ value: side, label: t(`appearance.tabs.${side}`) }))} />
        </div>
        <div className="doc-appearance__control">
          <label htmlFor={nameId} className="doc-appearance__label">{t('appearance.name')}</label>
          <Input id={nameId} size="sm" className="doc-appearance__name" value={name} maxLength={NAME_MAX}
            placeholder={t('appearance.namePlaceholder')} disabled={off || !!selected}
            aria-describedby={hint || replaces ? `${nameId}-hint` : undefined}
            onChange={(value) => setTyped({ base, value })} />
          {hint && <p id={`${nameId}-hint`} className="doc-appearance__hint">{hint}</p>}
          {replaces && <p id={`${nameId}-hint`} className="doc-appearance__note">{replaces}</p>}
        </div>
        <div className="doc-appearance__actions">
          <Button size="sm" variant="primary" disabled={!canSave} onClick={save}>{t('appearance.save')}</Button>
          <Button size="sm" variant="danger" disabled={!canDelete} onClick={() => setConfirming(true)}>{t('appearance.delete')}</Button>
        </div>
        {selected?.builtin && <p className="doc-appearance__note">{t('appearance.builtinNote')}</p>}
      </div>
      <ConfirmModal open={confirming} destructive onClose={() => setConfirming(false)} onConfirm={remove}
        title={t('appearance.deleteTitle', { name: selected ? tileName(selected) : '' })}
        message={t('appearance.deleteLead')}
        cancelLabel={t('appearance.cancel')} confirmLabel={t('appearance.deleteConfirm')} />
    </section>
  );
}

// Memoised: the pane renders on every edit and the agent's writes, and the
// props it passes change only with the doc's theme.
export default memo(AppearancePanel);
