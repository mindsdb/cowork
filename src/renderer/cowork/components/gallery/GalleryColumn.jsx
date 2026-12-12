import { useEffect, useId, useMemo, useRef, useState, useInsertionEffect } from 'react';
import Ico from '../Icons';
import { ActionBar, Button, Card, Input, Tabs, TabList, Tab } from '../ui';
import { Crumb, CrumbSep } from '../ui/Crumb';
import { SidePanel } from '../SidePanel';
import { MarkdownContent } from '../markdown/MarkdownContent';
import { answerMarkdown } from './galleryAnswer';
import { useTranslation } from '../../../lib/i18n';
import { productName } from '../../../lib/deploymentBrand';
import { ALL_CATEGORIES, filterGallery, nameOfUseCase } from './galleryFilter';
import { TASK_MODES, sampleLabel } from '../taskmodes/taskModes';
import { Icon } from '../ui/Icon';
import { samplePicture } from './samplePictures';
import Thumbnail from './Thumbnail';
import UseCaseStarts from './UseCaseStarts';
import UseCaseList from './UseCaseList';

/* What a card reads, in the reader's language. A sample's own words are
   Cowork's and translated (sampleLabel, the use case's name). An example's
   title and badge come from the console in English: other languages read it
   by the prompt it starts from instead, so the list never mixes languages.
   Read while drawing, not when the list is built: the use cases' words load
   with the chat catalog, which may land after the list is built. */
function entryText(entry, english) {
  if (entry.isSample || !english) return { title: sampleLabel(entry.sample), badge: nameOfUseCase(entry.mode) };
  return { title: entry.title, badge: entry.badge };
}
function useEnglish() {
  // Subscribes to the chat catalog, so the column draws again once it loads.
  const { i18n } = useTranslation('chat');
  return !i18n.language || i18n.language.startsWith('en');
}
import { runMinutes, startsNow, takesOwnFile } from './galleryRules';
import { trackGalleryExampleOpened, trackGallerySearched, trackGalleryUseCaseOpened } from '../../lib/analytics';

// How long a typed search must hold before it is recorded, so one search is
// one event rather than one per keystroke.
const SEARCH_SETTLE_MS = 1000;

// The same pill tabs as the own-work panel on Home, wrapping rather than
// scrolling sideways.
const pillTab = 'mb-0 rounded-full border border-solid border-line-2 px-3 py-[5px] [font-family:inherit] text-[12.5px] font-medium text-[var(--frost-700)] hover:text-[var(--text-strong)] aria-[selected=true]:border-[var(--text-strong)] aria-[selected=true]:bg-[var(--text-strong)] aria-[selected=true]:text-[var(--surface-0)]';

function Meta({ entry }) {
  const { t } = useTranslation('shell');
  const english = useEnglish();
  const minutes = runMinutes(entry.seconds);
  const parts = [entryText(entry, english).badge, minutes ? t('gallery.minutes', { count: minutes }) : null].filter(Boolean);
  return <span className="text-[12px] text-ink-3">{parts.join(' · ')}</span>;
}

function Row({ entry, onOpen, highlighted = false }) {
  const english = useEnglish();
  return (
    <button
      type="button"
      data-entry-id={entry.id}
      onClick={onOpen}
      className={`w-full flex items-center gap-3 p-2 rounded-lg border-0 text-left cursor-pointer font-[inherit] ${highlighted ? 'bg-[var(--surface-raised)]' : 'bg-transparent'} hover:bg-[var(--surface-raised)]`}
    >
      <Thumbnail src={entry.thumbnail} className="w-[104px] h-[64px] rounded-md shrink-0" />
      <span className="min-w-0 flex-1 flex flex-col gap-1">
        <span className="text-[14px] font-semibold text-ink leading-snug">{entryText(entry, english).title}</span>
        <Meta entry={entry} />
      </span>
    </button>
  );
}

/* On a use case, a finished example is a card with its picture, and a sample
   prompt a compact row: what the use case made, then what fills the box. */
function FinishedCard({ entry, onOpen }) {
  const english = useEnglish();
  return (
    <Card as="button" interactive flat padding="snug" data-entry-id={entry.id} onClick={onOpen} className="flex w-full items-center gap-3 text-left font-[inherit]">
      <Thumbnail src={entry.thumbnail} className="w-[104px] h-[64px] rounded-md shrink-0" />
      <span className="min-w-0 flex-1 flex flex-col gap-1">
        <span className="text-[14px] font-semibold text-ink leading-snug">{entryText(entry, english).title}</span>
        <Meta entry={entry} />
      </span>
    </Card>
  );
}

function PromptRow({ entry, onOpen }) {
  const glyph = samplePicture(entry.sample);
  return (
    <Card as="button" interactive flat padding="snug" data-entry-id={entry.id} onClick={onOpen} className="group flex w-full items-center gap-3 text-left font-[inherit]">
      <span aria-hidden="true" className="inline-flex shrink-0 text-ink-3">
        {glyph ? <Icon of={glyph} size={16} /> : (Ico[entry.mode.icon] ?? Ico.sparkle)(16)}
      </span>
      <span className="min-w-0 flex-1 text-[13.5px] text-ink leading-snug">{sampleLabel(entry.sample)}</span>
      <span aria-hidden="true" className="inline-flex shrink-0 text-ink-4 group-hover:text-ink-2">{Ico.arrowUpLeft(14)}</span>
    </Card>
  );
}

const sectionTitle = 'm-0 text-[11px] font-semibold tracking-[0.06em] uppercase text-ink-3';

function AnswerBlocks({ answer }) {
  const text = useMemo(() => answerMarkdown(answer), [answer]);
  return (
    <div className="flex flex-col gap-3">
      {text && <MarkdownContent text={text} variant="user" enableForms={false} enableCharts={false} animateStreamingWords={false} />}
      {answer.draft && (
        <div className="flex flex-col gap-1 rounded-lg border border-line bg-surface-2 p-3 text-body text-ink-2">
          {answer.draft.label && <span className="text-[12px] font-semibold text-ink-3">{answer.draft.label}</span>}
          <p className="m-0 whitespace-pre-line">{answer.draft.text}</p>
        </div>
      )}
    </div>
  );
}

function FileLink({ file, openExternal }) {
  const { t } = useTranslation('shell');
  const label = file.label || file.name;
  // The console serves these as attachments, so handing the address to the
  // browser saves the file on Desktop and on the web alike.
  return (
    <Card flat padding="snug" className="flex items-center justify-between gap-3">
      <span className="min-w-0 flex flex-col">
        <span className="text-[13px] text-ink">{label}</span>
        {file.what && <span className="text-[12px] text-ink-3">{file.what}</span>}
      </span>
      <Button size="sm" variant="default" onClick={() => openExternal(file.href)}>{Ico.download(14)} {t('gallery.download')}</Button>
    </Card>
  );
}

function Example({ entry, openExternal }) {
  const { t } = useTranslation('shell');
  // A live example opens in the browser rather than in a frame here: the
  // shell policies keep our own app domains (the console among them) out of
  // frame-src, and on Desktop the main process would add the local server's
  // token to an unmarked frame's requests.
  const live = entry.example && (entry.example.viewUrl || entry.example.src);
  return (
    <div className="flex flex-col gap-2">
      <Thumbnail src={entry.thumbnail} className="w-full h-[220px] rounded-lg border border-line" />
      {live && (
        <Button variant="default" size="sm" className="self-start" onClick={() => openExternal(live)}>
          {Ico.externalLink(14)} {t('gallery.playInBrowser')}
        </Button>
      )}
    </div>
  );
}

function Detail({ entry, position, total, query, onBack, onGallery = onBack, onStep, crumb, onStart, onOwnWork, onHide, openExternal, reserveCorner, focusRequest, homeState }) {
  const now = startsNow(entry, homeState);
  // A report that refreshes is made from public data, not a sample.
  const runNote = entry.sample?.refreshes || entry.sample?.publicData ? 'gallery.tryItPublicNote' : 'gallery.tryItNote';
  const { t } = useTranslation('shell');
  const headingRef = useRef(null);
  // Opening an example hides the row that had focus, which would drop focus to
  // the page and leave Escape and the arrow keys with nothing to act on.
  useEffect(() => {
    if (focusRequest) headingRef.current?.focus();
  }, [focusRequest]);
  const english = useEnglish();
  const minutes = runMinutes(entry.seconds);
  const facts = [
    entry.model ? t('gallery.builtWith', { model: entry.model }) : null,
    minutes ? t('gallery.minutes', { count: minutes }) : null,
    entry.needs ? t('gallery.needs', { needs: entry.needs }) : null,
  ].filter(Boolean);
  const files = [...entry.files, ...(entry.sampleInput ? [{ ...entry.sampleInput, what: entry.sampleInput.what || t('gallery.sampleInput') }] : [])];
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-line">
        <Button variant="subtle" size="sm" onClick={onBack}>
          {Ico.chevLeft(14)} {query ? t('gallery.backToResults', { query }) : t('gallery.backToAll')}
        </Button>
        <div className="flex items-center gap-1.5">
          <Button icon size="sm" variant="subtle" aria-label={t('gallery.previous')} data-step={-1} disabled={position <= 1} onClick={() => onStep(-1)}>{Ico.chevLeft(14)}</Button>
          <span className="text-[12px] text-ink-3 min-w-[44px] text-center" aria-live="polite">{t('gallery.position', { current: position, total })}</span>
          <Button icon size="sm" variant="subtle" aria-label={t('gallery.next')} data-step={1} disabled={position >= total} onClick={() => onStep(1)}>{Ico.chevRight(14)}</Button>
          <Button icon size="sm" variant="subtle" className="ml-1" aria-label={t('gallery.hide')} onClick={onHide}>{Ico.close(14)}</Button>
        </div>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 flex flex-col gap-3">
        <nav aria-label={t('gallery.breadcrumb')} className="-ml-1.5 flex items-center min-w-0">
          <Crumb label={t('gallery.title')} onClick={onGallery} />
          <CrumbSep />
          <Crumb label={crumb.label} onClick={crumb.onClick} />
        </nav>
        <Example entry={entry} openExternal={openExternal} />
        <h3 ref={headingRef} tabIndex={-1} className="outline-none m-0 text-[18px] font-semibold text-ink leading-snug">{entryText(entry, english).title}</h3>
        {entry.description && <p className="m-0 text-[13px] leading-relaxed text-ink-2">{entry.description}</p>}
        {entry.answer && (
          <section className="flex flex-col gap-2">
            <h4 className="m-0 text-[11px] font-semibold tracking-[0.06em] uppercase text-ink-3">{t('gallery.whatItMade', { product: productName('Cowork') })}</h4>
            <AnswerBlocks answer={entry.answer} />
          </section>
        )}
        {files.length > 0 && (
          <div className="flex flex-col gap-2">
            {files.map((file) => <FileLink key={file.href} file={file} openExternal={openExternal} />)}
          </div>
        )}
        {facts.length > 0 && <p className="m-0 text-[12px] text-ink-3">{facts.join(' · ')}</p>}
      </div>
      <div className={`px-4 py-3 border-t border-line flex flex-col gap-2 ${reserveCorner ? 'pr-12' : ''}`}>
        <ActionBar
          size="md"
          primary={{ label: t(now ? 'gallery.tryIt' : 'gallery.start'), onClick: () => onStart(entry, now) }}
          secondary={takesOwnFile(entry) && onOwnWork ? { label: t('gallery.ownFile'), onClick: onOwnWork } : null}
        />
        <p className="m-0 text-[12px] text-ink-3 text-right">{t(now ? runNote : 'gallery.startNote')}</p>
      </div>
    </div>
  );
}

/**
 * The Use Case Gallery beside Home: the console Gallery's finished examples,
 * with search, category tabs and an example view that steps through the
 * current list. Starting from an example hands its sample to Home, which fills
 * the composer and sends nothing.
 */
export default function GalleryColumn({
  manifest, failure = null, onRetry, onHide, onStart, onOwnWork = null,
  // Home's state a one-click send depends on (galleryRules.startsNow).
  filesAttached = false, setupNeeded = false,
  openExternal = () => {}, focusSearch = false, className = '',
  // Where the person is (search, tab, opened example), owned by the caller so
  // it survives a fold; without it the column keeps its own.
  place: placeProp = null, onPlaceChange = null,
  // 'panel' beside Home, drawn like the sidebar; 'sheet' over Home on a phone.
  variant = 'panel',
  // The person went back from the use case the column was opened on to the
  // use cases, so Home drops it from the box too.
  onClearMode = null,
  // Keeps the bottom-right corner clear for the app's Appearance button.
  reserveCorner = false,
  // How the person begins with the use case the column is on (its mode's
  // `starts`): the picked one's id, and the pick.
  pickedStart = null, onPickStart = null,
  // Opens the column on a use case from its first view's list, as the use
  // case's button under Home's box does (useHomeGallery.openUseCase).
  onPickUseCase = null,
}) {
  const { t } = useTranslation('shell');
  const [ownPlace, setOwnPlace] = useState({ query: '', category: ALL_CATEGORIES, mode: null, openId: null, openedFrom: null });
  const place = placeProp ?? ownPlace;
  const placeRef = useRef(place);
  useInsertionEffect(() => {
    placeRef.current = place;
  });
  const update = (patch) => {
    const next = { ...placeRef.current, ...patch };
    placeRef.current = next;
    (onPlaceChange ?? setOwnPlace)(next);
  };
  const { query, category, mode = null, openId } = place;
  const setQuery = (value) => update({ query: value });
  const setCategory = (value) => update({ category: value });
  const [focusDetail, setFocusDetail] = useState(0);
  const [focusList, setFocusList] = useState(null);
  const searchRef = useRef(null);
  const backRef = useRef(null);
  const asideRef = useRef(null);
  const listRef = useRef(null);
  const statusRef = useRef(null);
  const focusOnLoadRef = useRef(false);
  // Where focus lands in the list view: the search box, or on a use case,
  // which has none, its way back to the use cases.
  const landing = () => (placeRef.current.mode ? backRef.current : searchRef.current);
  const [focusSearchAfterBack, setFocusSearchAfterBack] = useState(0);
  useEffect(() => {
    if (focusSearchAfterBack) searchRef.current?.focus();
  }, [focusSearchAfterBack]);

  // When the gallery opens, move the cursor into it so Escape and the arrows work.
  // If an example is open, it covers the search box, so use the example's title.
  // This runs on open, and again when the person asks for the column while it is
  // open (the checklist's Try an example); picking an example already moves the cursor.
  // Before the list has loaded there is neither; the loading message holds focus
  // until the list arrives.
  useEffect(() => {
    if (!focusSearch) return;
    if (!manifest) {
      focusOnLoadRef.current = true;
      statusRef.current?.focus();
    } else if (openId) setFocusDetail((n) => n + 1);
    else landing()?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusSearch]);

  // Leaving an example removes the control that had focus. Put focus back on the
  // row of the example the person left, or the search box when that row is not
  // in the list now, so Escape and Tab keep working inside the column. A Start
  // here example is listed twice; return to the copy the person opened, which
  // is kept with the opened example so it survives a fold.
  useEffect(() => {
    if (!focusList || openId) return;
    const rows = [...(listRef.current?.querySelectorAll('[data-entry-id]') ?? [])]
      .filter((el) => el.dataset.entryId === focusList.id);
    const row = focusList.startHere ? rows[0] : rows[rows.length - 1];
    (row ?? landing())?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusList]);

  // The list replaces the loading message (and Try again, which hides itself
  // while the list loads); focus follows to the search box, or the opened
  // example's title, unless the person has since moved focus out of the column.
  useEffect(() => {
    if (!manifest || !focusOnLoadRef.current) return;
    focusOnLoadRef.current = false;
    const active = document.activeElement;
    if (active && active !== document.body && !asideRef.current?.contains(active)) return;
    if (placeRef.current.openId) setFocusDetail((n) => n + 1);
    else landing()?.focus();
  }, [manifest]);
  const retry = () => {
    focusOnLoadRef.current = true;
    statusRef.current?.focus();
    onRetry();
  };

  const view = useMemo(
    () => (manifest ? filterGallery(manifest, { query, category, mode }) : null),
    [manifest, query, category, mode],
  );
  // The use case the column was opened on, when it was (useHomeGallery.showFor).
  const useCase = mode ? TASK_MODES.find((m) => m.id === mode) ?? null : null;
  const modeLabel = useCase ? nameOfUseCase(useCase) || null : null;
  const backToUseCases = () => {
    update({ mode: null, category: ALL_CATEGORIES, openId: null, openedFrom: null });
    onClearMode?.();
    setFocusSearchAfterBack((n) => n + 1);
  };

  // One search is one event: keyed on the text alone, so a tab clicked while
  // searching does not record it again. The count is the one at settle time.
  const viewRef = useRef(view);
  useInsertionEffect(() => {
    viewRef.current = view;
  });
  const searching = Boolean(view?.searching);
  useEffect(() => {
    if (!searching) return undefined;
    const timer = setTimeout(() => trackGallerySearched(query.trim().length, viewRef.current?.list.length ?? 0), SEARCH_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [query, searching]);

  const list = view?.list ?? [];
  const finished = useCase ? list.filter((entry) => !entry.isSample) : [];
  const prompts = useCase ? list.filter((entry) => entry.isSample) : [];
  const finishedId = useId();
  const promptsId = useId();
  // What an opened example steps through: on a use case its finished examples
  // only, since a sample prompt has no example to open and fills the box.
  const steps = useCase ? finished : list;
  // The use case's own copy first: an example it shares starts under it.
  const opened = openId
    ? steps.find((entry) => entry.id === openId) ?? manifest?.entries.find((entry) => entry.id === openId) ?? null
    : null;
  const index = opened ? steps.findIndex((entry) => entry.id === opened.id) : -1;

  const open = (entry, from) => {
    // A sample prompt has no finished example to show: it fills the box.
    if (entry.isSample) {
      onStart(entry, false);
      return;
    }
    update({ openId: entry.id, openedFrom: from });
    if (from !== 'step') setFocusDetail((n) => n + 1);
    trackGalleryExampleOpened(entry.id, from);
  };
  const leave = (patch = {}) => {
    const { openId: from, openedFrom } = placeRef.current;
    update({ ...patch, openId: null, openedFrom: null });
    setFocusList({ id: from, startHere: openedFrom === 'start_here' });
  };
  // Landing on the first or last example disables the step button that was
  // pressed or focused, which drops focus to the page; the heading takes it.
  // Safari doesn't focus a clicked button, so focus on the page counts too.
  const step = (delta) => {
    const landing = index + delta;
    const next = steps[landing];
    if (!next) return;
    const active = document.activeElement;
    const losesFocus = !active || active === document.body || Number(active.dataset?.step) === delta;
    open(next, 'step');
    if (losesFocus && (landing === 0 || landing === steps.length - 1)) setFocusDetail((n) => n + 1);
  };

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      onHide('escape');
      return;
    }
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target?.tagName || '');
    if (!opened || typing) return;
    if (event.key === 'ArrowLeft') step(-1);
    if (event.key === 'ArrowRight') step(1);
  };

  const Frame = variant === 'panel' ? SidePanel : 'aside';
  const tabs = view ? [{ category: ALL_CATEGORIES, label: t('gallery.all') }, ...view.categories.map((name) => ({ category: name, label: name }))] : [];

  return (
    // Beside Home it is the shared right-hand panel; in the phone's sheet it
    // fills the sheet.
    <Frame
      ref={asideRef}
      aria-labelledby="home-gallery-title"
      onKeyDown={onKeyDown}
      {...(variant === 'panel' ? { floating: false } : null)}
      className={`home-gallery flex flex-col min-h-0 h-full overflow-hidden ${variant === 'panel' ? '' : 'bg-[var(--sidebar-bg,var(--surface))]'} ${className}`}
    >
      {opened ? (
        <Detail
          entry={opened}
          position={index + 1}
          total={steps.length}
          query={view?.searching ? query.trim() : ''}
          onBack={() => leave()}
          // On a use case the gallery crumb is the way back to the gallery's
          // list, as "Use cases" is.
          onGallery={modeLabel ? backToUseCases : undefined}
          onStep={step}
          crumb={modeLabel
            // On a use case the crumb is the use case, so it goes back to every
            // section of it rather than to a category tab it has none of.
            ? { label: modeLabel, onClick: () => leave() }
            : { label: opened.category, onClick: () => leave({ category: opened.category, query: '' }) }}
          onStart={onStart}
          homeState={{ filesAttached, setupNeeded }}
          onOwnWork={onOwnWork}
          onHide={() => onHide('button')}
          openExternal={openExternal}
          reserveCorner={reserveCorner}
          focusRequest={focusDetail}
        />
      ) : null}
      {/* The list stays mounted under an opened example, so Back returns to the
          same search, tab and scroll position. */}
      <div className={`flex-1 min-h-0 flex flex-col ${opened ? 'hidden' : ''}`}>
        {modeLabel ? (
          <div className="px-4 pt-3 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <Button ref={backRef} variant="subtle" size="sm" className="-ml-1.5" aria-label={t('gallery.backToUseCases')} onClick={backToUseCases}>
                {Ico.chevLeft(14)} {t('gallery.useCases')}
              </Button>
              <Button icon size="sm" variant="subtle" className="-mr-1.5" aria-label={t('gallery.hide')} onClick={() => onHide('button')}>{Ico.close(14)}</Button>
            </div>
            <div className="flex flex-col gap-2" data-testid="use-case-header">
              <div className="flex items-center gap-3">
                <span aria-hidden="true" className="inline-grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-[color-mix(in_srgb,var(--accent)_12%,transparent)] text-accent">
                  {(Ico[useCase.icon] ?? Ico.sparkle)(18)}
                </span>
                <h2 id="home-gallery-title" className="m-0 text-[19px] font-semibold text-ink">{modeLabel}</h2>
              </div>
              {useCase.summary && <p className="m-0 text-[13px] leading-snug text-ink-2">{useCase.summary}</p>}
            </div>
          </div>
        ) : (
        <div className="px-4 pt-4 flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-3">
              <h2 id="home-gallery-title" className="m-0 text-[17px] font-semibold text-ink">{t('gallery.title')}</h2>
              <Button icon size="sm" variant="subtle" className="-mr-1.5" aria-label={t('gallery.hide')} onClick={() => onHide('button')}>{Ico.close(14)}</Button>
            </div>
            <p className="m-0 text-[13px] leading-snug text-ink-2">{t('gallery.intro', { product: productName('Cowork') })}</p>
          </div>
          {manifest && (
            <>
              <Input
                ref={searchRef}
                type="search"
                aria-label={t('gallery.searchLabel')}
                value={query}
                onChange={setQuery}
                placeholder={t('gallery.searchPlaceholder')}
                leading={Ico.search(14)}
                wrapperClassName="w-full"
              />
              <Tabs value={category} onValueChange={setCategory}>
                <TabList className="flex-wrap gap-[6px] border-b-0" aria-label={t('gallery.tabsLabel')}>
                  {tabs.map((tab) => {
                    const count = view.counts[tab.category] ?? 0;
                    return (
                      <Tab key={tab.category} value={tab.category} className={`${pillTab} ${count ? '' : 'opacity-60'}`}>
                        {tab.label} <span className="opacity-70">{count}</span>
                      </Tab>
                    );
                  })}
                </TabList>
              </Tabs>
            </>
          )}
        </div>
        )}
        <div ref={listRef} className={`flex-1 min-h-0 overflow-y-auto px-2 pt-3 flex flex-col gap-1 ${reserveCorner ? 'pb-14' : 'pb-3'}`}>
          {useCase && onPickStart && (
            <UseCaseStarts mode={useCase} picked={pickedStart} onPick={onPickStart} />
          )}
          {manifest && onPickUseCase && (
            <UseCaseList
              items={view.useCases}
              onPick={(modeId) => {
                trackGalleryUseCaseOpened(modeId, view.searching ? 'search' : 'list');
                onPickUseCase(modeId);
              }}
            />
          )}
          {!manifest && (
            <div ref={statusRef} tabIndex={-1} role="status" className="px-2 flex flex-col items-start gap-2 outline-none">
              <p className="m-0 text-[13px] text-ink-2">{failure ? t('gallery.unavailable') : t('gallery.loading')}</p>
              {failure && onRetry && <Button variant="subtle" size="sm" onClick={retry}>{t('gallery.retry')}</Button>}
            </div>
          )}
          {manifest && view.searching && (
            <p role="status" className="m-0 px-2 pb-1 text-[13px] text-ink-2">{t('gallery.results', { count: list.length })}</p>
          )}
          {manifest && view.startHere.length > 0 && (
            <>
              <h3 className="m-0 px-2 pt-1 text-[11px] font-semibold tracking-[0.06em] uppercase text-ink-3">{t('gallery.startHere')}</h3>
              {view.startHere.map((entry) => <Row key={`start-${entry.id}`} entry={entry} onOpen={() => open(entry, 'start_here')} highlighted />)}
              <h3 className="m-0 px-2 pt-3 text-[11px] font-semibold tracking-[0.06em] uppercase text-ink-3">{t('gallery.allExamples')}</h3>
            </>
          )}
          {manifest && !useCase && list.map((entry) => (
            <Row key={entry.id} entry={entry} onOpen={() => open(entry, view.searching ? 'search' : 'list')} />
          ))}
          {manifest && useCase && finished.length > 0 && (
            <section aria-labelledby={finishedId} className="px-2 pt-1 pb-2 flex flex-col gap-2">
              <h3 id={finishedId} className={sectionTitle}>{t(useCase.arrivals ? 'gallery.seeWorking' : 'gallery.seeFinished')}</h3>
              {finished.map((entry) => <FinishedCard key={entry.id} entry={entry} onOpen={() => open(entry, 'list')} />)}
            </section>
          )}
          {manifest && useCase && prompts.length > 0 && (
            <section aria-labelledby={promptsId} className="px-2 pt-1 pb-2 flex flex-col gap-2">
              <h3 id={promptsId} className={sectionTitle}>{t('gallery.fromPrompt')}</h3>
              {prompts.map((entry) => <PromptRow key={entry.id} entry={entry} onOpen={() => open(entry, 'list')} />)}
            </section>
          )}
          {manifest && list.length === 0 && (
            <p className="m-0 px-2 text-[13px] text-ink-2">{t('gallery.noResults', { product: productName('Cowork') })}</p>
          )}
        </div>
      </div>
    </Frame>
  );
}
