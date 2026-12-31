import { useEffect, useLayoutEffect, type RefObject } from 'react';
import { Text, type Extension } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';

import { dispatchInPlace, isCaretOffScreen } from '../../components/markdown/editorJoin';
import type { MarkdownEditorHandle } from '../../components/markdown/MarkdownEditor';
import { splitFileText, type EditorText } from '../../components/markdown/markdownEditorText';
import { changedBlocks, changedRanges, markChanged } from './changedBlocks';
import { clashView, setClashes, shownClashes, takeTheirs, type MergedChanges } from './clashView';
import { clashBase, clashPlacesIn, mergedChanges, mergeVersion, withKeptIds } from './draftMerge';
import { lacksSave, mergeBase } from './mergeBase';
import { listVersions, readVersion, type PageVersion, type PageVersionDetail } from './pages';
import { textEdits } from './savedText';
import type { MergeClash } from './threeWayMerge';
import type { DraftFile, PageSaveNow, StoredBody, UsePageSave } from './usePageSave';

/* Joins the versions that others save into the text of an open edit.

   There is one way in, join(), for a page with nothing to save, a draft, a
   restored draft the user hasn't touched, a save that raced another writer's,
   a draft that opens again with its clash, and each later version. It reads
   the version, finds the text both sides build on, merges in one task that no
   key can get into, and tells the saver. Where both sides changed one
   paragraph, a clash opens there, and the saver holds every save until the
   user closes it with one of its buttons. */

/* What the joins read of the page, as its last render had it. */
export interface JoinsPage {
  /* The newest version of the page the window knows of. */
  getHead: () => number;
  /* The page's versions, as last listed. */
  versions: readonly PageVersion[];
  /* The page as last read. */
  read: StoredBody | null;
  /* The editor shows: its page is on screen, with no diff in its place. */
  isShown: boolean;
  /* How long the user stops typing before a clash merges again. */
  idleMs: number;
  /* Whether the draft is a restored one the user hasn't touched. */
  isRestored: () => boolean;
  /* The editor holds `file` now, with a version joined. */
  onJoined: (file: EditorText) => void;
  /* The user chose the text of a clash, or the page holds a save of it, which
     makes a restored draft theirs. */
  onChosen: () => void;
  /* Whether the versions that a join needs couldn't be read. */
  onFailed: (failed: boolean) => void;
}

type JoinsSaver = Pick<UsePageSave, 'now' | 'posted' | 'takeLost' | 'rebase' | 'closeClash'>;

/* A version on its way into the text. */
interface NewerVersion {
  number: number;
  /* Its stored text. */
  body: string;
  /* Its entry in the page's list. Null where the list can't be read, or lacks
     it, and the page as last read stands in for it. */
  entry: PageVersion | null;
  /* The list its links are followed in. */
  versions: readonly PageVersion[];
}

/* The draft beside the version it clashes with, for the diff. */
export interface ClashDiff {
  draft: string;
  theirs: PageVersionDetail;
  clashes: readonly MergeClash[];
}

/* A version that joined, and the clashes it left in the text. */
interface ShownWith {
  version: PageVersion;
  body: string;
  merged: MergedChanges;
  clashes: readonly MergeClash[];
}

/* The text both sides build on, null for none that is known, or `later` where
   the version can only join once the open clash is closed. `replaced` says that
   the version takes the place of the whole text (DraftJoin). */
type CommonText = { base: EditorText | null; replaced?: boolean } | 'later';

export class PageJoins {
  /* For the page's editor: its clashes, the marks beside what a version
     changed, and what tells the joins of its view and of the user's edits. */
  readonly extension: Extension;
  private view: EditorView | null = null;
  private page: JoinsPage | null = null;
  private isClosed = false;
  /* What the last join showed. The saver knows whether its clash is open. */
  private shown: ShownWith | null = null;
  /* The document that join left, or a choice between two texts since. It holds
     nothing to merge again. */
  private merged: Text | null = null;
  private running: Promise<void> | null = null;
  /* The version that loads, or the last one that did. */
  private loading: { version: number; controller: AbortController } | null = null;
  /* The list and the page read as they were when a read failed. The next list,
     which also comes as the connection is back, or the next read of the page
     tries again. */
  private failedWith: Pick<JoinsPage, 'versions' | 'read'> | null = null;
  /* The version that waits for the open clash to close. */
  private later: number | null = null;
  private pause: ReturnType<typeof setTimeout> | null = null;

  /* `file` is what the text in the editor has beside its lines: the line break
     that joins them, and whether a byte order mark starts the file. */
  constructor(
    private readonly pageId: string, private readonly saver: JoinsSaver, private readonly editor: RefObject<MarkdownEditorHandle | null>,
    private file: DraftFile,
  ) {
    this.extension = [
      clashView, changedBlocks,
      ViewPlugin.define(view => this.attach(view)),
      EditorView.updateListener.of(({ docChanged, transactions }) => {
        if (docChanged) this.edited(transactions.some(tr => tr.isUserEvent('undo') || tr.isUserEvent('redo')));
      }),
    ];
  }

  get separator(): DraftFile['separator'] {
    return this.file.separator;
  }

  /* A clash whose pause ended while the editor was hidden merges again as the
     editor shows. */
  configure(page: JoinsPage): void {
    const isBack = page.isShown && !this.page?.isShown;
    this.page = page;
    if (isBack) void this.mergeAgain();
  }

  /* The view opens after the page's effects ran, so it asks once more. */
  private attach(view: EditorView) {
    this.view = view;
    queueMicrotask(() => { void this.joinNewer(); });
    return {};
  }

  start(): void {
    this.isClosed = false;
  }

  /* Ends every join, as the page closes or hands its draft over. */
  close = (): void => {
    this.isClosed = true;
    this.loading?.controller.abort();
  };

  /* The editor opens `file` in a new document, with nothing joined to it. */
  reset({ separator, bom }: DraftFile): void {
    this.file = { separator, bom };
    this.retry();
  }

  /* The page's newest version holds the draft's text, so no clash is left. */
  closeAll(): void {
    this.view?.dispatch({ effects: setClashes.of([]) });
  }

  /* Reads again what failed. */
  retry = (): void => {
    this.failedWith = null;
    this.page?.onFailed(false);
  };

  /* Joins every version that waits, one after the other, and resolves once
     none can join. A save the user asks for waits for it. The page also calls
     it at each render. A newer version takes the place of one that is still
     loading, and nothing loads for an editor that no longer shows. */
  joinNewer = (): Promise<void> => {
    const next = this.nextVersion();
    if (this.loading && this.loading.version !== next) this.loading.controller.abort();
    if (this.running) return this.running;
    if (next === null) return Promise.resolve();
    this.running = this.joinAll().finally(() => { this.running = null; });
    return this.running;
  };

  private async joinAll(): Promise<void> {
    for (let next = this.nextVersion(); next !== null; next = this.nextVersion()) {
      const controller = new AbortController();
      this.loading = { version: next, controller };
      try {
        await this.join(next, controller.signal);
        this.failedWith = null;
      } catch {
        if (!controller.signal.aborted) this.fail();
      }
    }
    if (this.failedWith === null) this.page?.onFailed(false);
  }

  private fail(): void {
    if (!this.page) return;
    const { versions, read } = this.page;
    this.failedWith = { versions, read };
    this.page.onFailed(true);
  }

  /* The version to join now, or null when none waits, or none can join yet. A
     draft that opens with a clash shows that one first. Then comes the version
     that a save of the user's raced, and then the newest one. */
  private nextVersion(): number | null {
    if (this.isClosed || !this.page?.isShown || !this.editor.current?.document()) return null;
    if (this.failedWith?.versions === this.page.versions && this.failedWith.read === this.page.read) return null;
    const head = this.page.getHead();
    const { baseVersion, ownVersions, race, clash } = this.saver.now();
    if (clash === 'damaged') return baseVersion;
    if (clash && !this.shown) return clash.version;
    const next = race ? race.first : head > baseVersion && !ownVersions.has(head) ? head : null;
    return clash && next === this.later ? null : next;
  }

  /* One join, from the version list to the saver. */
  private async join(number: number, signal: AbortSignal): Promise<void> {
    /* The answer of a save on its way moves the draft's base, or names a race. */
    await this.saver.posted();
    const newer = await this.readNewer(number, signal);
    if (await this.tookLostSave(newer, signal)) return;
    const known = this.saver.now();
    const isClean = this.isClean(known);
    const common = await this.commonText(newer, known, isClean, signal);
    if (common === 'later') {
      this.later = number;
      return;
    }
    await this.editor.current?.settled();
    /* What the input method wrote may ask for another base, and the editor may
       have hidden. Then the next round starts over. */
    if (this.isClean() !== isClean || this.nextVersion() !== number) return;
    const file = this.write(newer, common);
    if (file) this.page?.onJoined(file);
  }

  /* The version with its place in the page's list, which is read again when
     the last one doesn't hold it yet. A page with nothing to save can take
     this one without the list, unless its text is a save of this window's:
     only the list says whether the version holds that save's words. */
  private async readNewer(number: number, signal: AbortSignal): Promise<NewerVersion> {
    const { read = null, versions: listed = [] } = this.page ?? {};
    const isListed = ({ version }: PageVersion) => version === number;
    const versions = listed.some(isListed) ? listed : await listVersions(this.pageId, signal).catch(() => listed);
    const entry = versions.find(isListed) ?? null;
    const body = read?.version === number ? read.body : (await readVersion(this.pageId, number, signal)).body_markdown;
    if (!entry && (!this.isClean() || this.lacksSaves(versions, null))) throw new Error('The page lists no version ' + number);
    return { number, body, entry, versions };
  }

  /* Whether a version the page lists is a save of this window's whose answer
     never came. Taken as that save, it can't clash with the draft it came
     from. The newer version may be that save, or be built on it. A save that
     never landed has the same parent as others, so the text decides. The list
     starts with the newest version, and the oldest save goes first: it says
     which version the saves replaced. An agent, an edit outside the app or a
     Restore can bring the page to the same text, and is no save of this
     window's. A restored draft that turns out to be such a save is the user's
     own text, and its line goes. */
  private async tookLostSave({ number, body, versions }: NewerVersion, signal: AbortSignal): Promise<boolean> {
    const { lost } = this.saver.now();
    for (const { version, base_version: from, actor, restored_from: restored } of [...versions].reverse()) {
      if (actor.kind !== 'user' || restored !== null || !lost.some(({ save }) => save.base_version === from)) continue;
      const text = version === number ? body : (await readVersion(this.pageId, version, signal)).body_markdown;
      if (!this.saver.takeLost(version, text)) continue;
      this.page?.onChosen();
      return true;
    }
    return false;
  }

  /* Whether the page has nothing to save: its text is its base's. A save that
     raced another writer's lacks that version's words, so it has. */
  private isClean({ state, race }: PageSaveNow = this.saver.now()): boolean {
    return race === null && (state.kind === 'clean' || state.kind === 'saved') && !this.page?.isRestored();
  }

  /* Whether the page's `newer` version lacks a save of the user's that the
     draft holds. One that names no version it was built on is taken as it is.
     Where no list places it, the draft may lose a save only when it is one of
     this window's own. */
  private lacksSaves(versions: readonly PageVersion[], newer: PageVersion | null, known = this.saver.now()): boolean {
    if (!newer) return known.ownParents.has(known.baseVersion);
    return newer.base_version !== null && lacksSave(versions, known.baseVersion, newer, known);
  }

  /* The text to merge the draft and the newer version from. */
  private async commonText(newer: NewerVersion, known: PageSaveNow, isClean: boolean, signal: AbortSignal): Promise<CommonText> {
    const { clash, baseVersion, stored } = known;
    /* A draft opens again with its clash, as it was stored with it. */
    if (clash === 'damaged') return { base: null };
    if (clash && !this.shown) return { base: clashBase(newer.body, clash.parts) };
    const from = newer.entry && mergeBase(newer.versions, baseVersion, newer.entry, known);
    /* The text holds the clash's version already, except where they clash. */
    if (clash && this.shown) return from === clash.version ? { base: clashBase(this.shown.body, clash.parts) } : 'later';
    /* A page with nothing to save takes the newer version whole, unless that
       one lacks a save of the user's: the words of that save then stay. */
    if (stored && from === baseVersion) return { base: splitFileText(stored.body) };
    if (stored && isClean && !this.lacksSaves(newer.versions, newer.entry, known)) {
      return { base: splitFileText(stored.body), replaced: true };
    }
    if (from === null) return { base: null };
    return { base: splitFileText((await readVersion(this.pageId, from, signal)).body_markdown) };
  }

  /* Whether the page's newest version waits to join and lacks a save of the
     user's, so what reads the page now misses those words. A version the list
     doesn't hold yet may lack one too, until the next list places it. */
  missesSaves(): boolean {
    if (!this.page) return false;
    const { versions } = this.page;
    const head = this.page.getHead();
    const entry = versions.find(({ version }) => version === head);
    return head > this.saver.now().baseVersion && (!entry || this.lacksSaves(versions, entry));
  }

  /* Merges the version into the text as it is now, in one task, so no key
     lands between the text that is read and the text that is written. Answers
     the joined file, or null when the editor has closed. */
  private write(
    { number, body, entry }: Omit<NewerVersion, 'versions'>, { base, replaced = false }: Exclude<CommonText, 'later'>,
  ): EditorText | null {
    const doc = this.editor.current?.document();
    if (!doc || !this.page) return null;
    const draft: EditorText = { ...this.file, text: doc.sliceString(0, doc.length, this.file.separator) };
    const merge = mergeVersion(draft, base, body);
    const { file, clashes } = merge;
    const next = Text.of(file.text.split(file.separator));
    const edits = textEdits(doc, next);
    const effects = [];
    if (entry && this.view) {
      const { state } = this.view;
      /* The clash's own version merges again into a text that holds the rest of it. */
      const merged = this.shown?.version.version === number ? this.shown.merged : mergedChanges(doc, next, edits, file);
      const places = clashPlacesIn(next, merge, { version: entry, body }, merged);
      effects.push(
        setClashes.of(withKeptIds(places, shownClashes(state), state.changes([...edits]))),
        markChanged.of({ version: entry, ranges: changedRanges(edits) }),
      );
      this.shown = { version: entry, body, merged, clashes };
    }
    this.file = { separator: file.separator, bom: file.bom };
    this.editor.current?.join({ changes: edits, separator: file.separator, effects });
    this.merged = next;
    this.saver.rebase(number, body, this.file, { clashes, restored: this.page.isRestored(), replaced });
    return file;
  }

  /* A clash can close, or change its lines, with the user's own edit, so it
     merges again once the user stops typing. An undo or a redo can bring back
     text the clash was closed with, so it doesn't wait. The editor takes no
     change while it tells of one, so the merge runs right after. */
  private edited(isUndo: boolean): void {
    if (this.pause !== null) clearTimeout(this.pause);
    if (isUndo) queueMicrotask(() => { void this.mergeAgain(); });
    else this.pause = setTimeout(() => { void this.mergeAgain(); }, this.page?.idleMs);
  }

  /* Merges the version of the open clash into the text again, from the text
     both sides share. It closes a clash whose edit the user took back, or
     whose text is now the same on both sides. */
  private async mergeAgain(): Promise<void> {
    await this.editor.current?.settled();
    this.mergeTyped();
  }

  /* Text that hasn't changed since the last merge isn't merged again: that
     would only bring a paragraph the user has kept back into a clash beside it. */
  private mergeTyped(): void {
    const { clash } = this.saver.now();
    const doc = this.editor.current?.document();
    if (this.isClosed || !this.page?.isShown || !this.shown || !clash || clash === 'damaged' || !doc || this.merged?.eq(doc)) return;
    const { version, body } = this.shown;
    this.write({ number: version.version, body, entry: version }, { base: clashBase(body, clash.parts) });
  }

  /* The two texts a clash shows in its columns, the user's as it is now. */
  private columnsOf(id: string): { mine: string; theirs: string } | null {
    const state = this.view?.state;
    const clash = state && shownClashes(state).find(shown => shown.id === id);
    return clash ? { mine: state.sliceDoc(clash.from, clash.to), theirs: clash.theirs.join('\n') } : null;
  }

  /* Runs `choose` on the clash the user pressed a button of. The text typed
     since the last merge is merged first, which can close that clash, or widen
     it over text beside it. The button then only shows the new columns, and
     the user presses it again knowing what goes. */
  private async settle(id: string, choose: (view: EditorView) => void): Promise<void> {
    await this.editor.current?.settled();
    const pressed = this.columnsOf(id);
    this.mergeTyped();
    const { view } = this;
    const left = this.columnsOf(id);
    if (!view || !pressed || !left || left.mine !== pressed.mine || left.theirs !== pressed.theirs) return;
    const part = shownClashes(view.state).findIndex(clash => clash.id === id);
    const { from, to } = shownClashes(view.state)[part];
    const { head } = view.state.selection.main;
    /* The text has the focus once a clash closes. A caret off screen, as at the
       start of a text that was opened again, goes to the end of the paragraph,
       so the next key lands where the user is looking. It goes there before the
       choice, so its row stays in place, and again for the text that then
       stands there. */
    const bringsCaret = (head < from || head > to) && isCaretOffScreen(view);
    const after = view.state.doc.length - to;
    if (bringsCaret) this.caretToEnd(view, to);
    choose(view);
    if (bringsCaret) this.caretToEnd(view, view.state.doc.length - after);
    this.merged = view.state.doc;
    if (this.shown) this.shown = { ...this.shown, clashes: this.shown.clashes.filter((_, index) => index !== part) };
    this.page?.onChosen();
    this.saver.closeClash(part);
  }

  /* Puts the caret after the last word before `to`: the end of a paragraph that
     ends there, or of the text before one that was deleted. */
  private caretToEnd(view: EditorView, to: number): void {
    const { doc, selection } = view.state;
    const anchor = doc.sliceString(0, to).trimEnd().length;
    if (anchor !== selection.main.head) view.dispatch({ selection: { anchor } });
  }

  /* The text stays as it is, and the page saves it. */
  keepYours = (id: string): Promise<void> => this.settle(id, view => {
    dispatchInPlace(view, { effects: setClashes.of(shownClashes(view.state).filter(clash => clash.id !== id)) });
  });

  /* The newer version's lines take the place of the user's, as an edit of the
     user's own that one undo takes back. */
  useTheirs = (id: string): Promise<void> => this.settle(id, view => {
    const taken = takeTheirs(view.state, id);
    if (taken) dispatchInPlace(view, taken);
  });

  /* The draft as it is now beside the version it clashes with, or null when
     the editor has closed. */
  diff = async (): Promise<ClashDiff | null> => {
    await this.mergeAgain();
    const doc = this.editor.current?.document();
    if (!doc || !this.shown) return null;
    const { version, body, clashes } = this.shown;
    return { draft: doc.sliceString(0, doc.length, this.file.separator), theirs: { ...version, body_markdown: body }, clashes };
  };
}

/* The joins of one open edit. They run at each render that brings a newer
   version, or an editor that can take one. */
export function usePageJoins(joins: PageJoins, page: JoinsPage): void {
  useEffect(() => {
    joins.start();
    return joins.close;
  }, [joins]);
  useLayoutEffect(() => { joins.configure(page); });
  useEffect(() => { void joins.joinNewer(); });
}
