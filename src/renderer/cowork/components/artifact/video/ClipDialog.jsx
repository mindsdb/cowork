// Generate a video clip (ENG-6075), and, from a video's preview, insert one
// at the playhead or over the selected range.
//
// The clip runs on the person's video model (lib/videoGenerationApi). The
// dialog takes the prompt (references are tagged `@Image1`, `@Video1`,
// `@Audio1`), the references (uploaded files, artifacts and Anton's outputs,
// and from the video previewed its frame on screen or selected range on the
// desktop, the whole video elsewhere), the mode, and the duration, ratio and
// moderation, chosen for this clip: 10 s, the video previewed's ratio (else
// 16:9) and auto moderation to start with. A clip takes one to four
// minutes; the dialog says "Generating…" and how long it has been, then plays
// the clip, which the person keeps as an artifact of the project.
//
// The modes, as the video API has them: a new clip from the prompt and the
// references; continue, which carries on (`previousVideo`) from the clip made
// here last, else from the video previewed (its range on the desktop), else
// from the first video reference; and
// edit, which sends the video previewed (its selected range on the desktop)
// as the reference the prompt changes.
//
// With `insert`, a second tab lists the clips already in the project, and a
// finished clip (kept first) or a chosen one goes back through `insert.onInsert`.

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import './videoPreview.css';
import { ToggleGroup as BaseToggleGroup } from '@base-ui/react/toggle-group';
import { Toggle as BaseToggle } from '@base-ui/react/toggle';
import Ico from '../../Icons';
import { Button, Input, Select, Spinner, Textarea } from '../../ui';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../ui/Modal';
import { fetchArtifacts } from '../../../api';
import { useTranslation } from '../../../../lib/i18n';
import { isVideoArtifact } from '../../../lib/artifactKinds';
import {
  clipOptions, VIDEO_DURATION_MAX, VIDEO_DURATION_MIN, VIDEO_MODERATION, VIDEO_RATIOS,
} from '../../../lib/settingsTransform';
import {
  artifactSource, CLIP_MODES, clipContentUrl, clipMediaLink, clipRequestBody, MAX_REFERENCE_TOTAL_BYTES,
  MAX_REFERENCE_TOTAL_MB, MAX_REFERENCES, REFERENCE_ACCEPT, referenceRole, referencesBytes, referencesOverLimit,
  referenceTags, saveClipArtifact, uploadClipReference, videoIsConformed,
} from '../../../lib/videoGenerationApi';
import { createDraftFileLink } from '../../../lib/artifactWorkspaceApi';
import { useDraftLinks } from '../../../../lib/draftLinks';
import { usesDraftLink } from '../htmlPreviewSource';
import { formatTimeRange, formatVideoTime } from '../../../lib/videoTime';
import { clipErrorMessage, useClipGeneration } from './useClipGeneration';
import { usePlayheadAcrossLinks, useVideoSrc, videoFileUrl } from './useVideoReview';

const artifactName = (a) => a?.title || (a?.path || '').split('/').pop() || '';

let nextRefId = 0;
const refId = () => `ref-${(nextRefId += 1)}`;

/**
 * A finished or chosen clip, played in the dialog from `url`, or on the web
 * from the signed link `mintLink` gives (useVideoSrc), keeping the playhead
 * when a link is renewed.
 */
function ClipPlayer({ url, label, mintLink = null }) {
  const [errored, setErrored] = useState('');
  const { src, failed, refresh } = useVideoSrc(url, mintLink);
  const playhead = usePlayheadAcrossLinks(src, url);
  const { t } = useTranslation('artifacts');
  if (failed || (src && errored === src)) return <div className="text-sm text-ink-3">{t('video.failed')}</div>;
  if (!src) return <div className="text-sm text-ink-3"><Spinner /> {t('video.loading')}</div>;
  return (
    <video
      className="clip-dialog-player"
      src={src}
      controls
      playsInline
      preload="metadata"
      aria-label={label}
      onTimeUpdate={(event) => playhead.note(event.currentTarget)}
      onPlay={(event) => playhead.note(event.currentTarget)}
      onPause={(event) => playhead.note(event.currentTarget)}
      onLoadedMetadata={(event) => playhead.restore(event.currentTarget)}
      onError={() => { if (!refresh()) setErrored(src); }}
    >
      <track kind="captions" />
    </video>
  );
}

export function ClipDialog({
  open,
  onClose,
  // A multi-tenant server, which cuts no frames or ranges: the whole video goes instead.
  orgMode = false,
  // The project whose artifacts can be references and clips to insert, and
  // where a finished clip is kept. Without one a clip can be watched, not kept.
  projectId = '',
  // The video being previewed: `{ artifact, sidecar, time, selection }`, for
  // its frame, its range, and to continue or edit it (the sidecar says whether
  // a cloud server can). Null outside a preview.
  source = null,
  // `{ label, onInsert(clipArtifact) }`: insert a clip into the video previewed.
  insert = null,
  // A video model can run (one is listed, and zero data retention doesn't
  // rule it out). Without one the dialog explains, and inserting offers the
  // project's clips alone.
  canGenerate = true,
}) {
  const { t } = useTranslation('artifacts');
  const titleId = useId();
  const promptId = useId();
  const promptHintId = useId();
  const durationId = useId();
  const fileId = useId();
  const statusId = useId();
  const fileRef = useRef(null);
  // Chosen per clip: the video previewed's ratio when it is one the API takes.
  const defaults = clipOptions({ ratio: source?.sidecar?.aspect });
  const [pickedTab, setTab] = useState(null);
  // Without a video model, inserting starts on the clips the project has.
  const tab = !insert ? 'generate' : (pickedTab || (canGenerate ? 'generate' : 'existing'));
  const [mode, setMode] = useState('new');
  const [prompt, setPrompt] = useState('');
  const [duration, setDuration] = useState(defaults.duration);
  const [ratio, setRatio] = useState(defaults.ratio);
  const [moderation, setModeration] = useState(defaults.moderation);
  // The dialog stays mounted while closed (with no source): each opening starts
  // its clip from the video previewed then.
  const [openSeen, setOpenSeen] = useState(open);
  if (openSeen !== open) {
    setOpenSeen(open);
    if (open) {
      setDuration(defaults.duration);
      setRatio(defaults.ratio);
      setModeration(defaults.moderation);
    }
  }
  const [references, setReferences] = useState([]);
  const [uploading, setUploading] = useState(0);
  const [formError, setFormError] = useState('');
  const [artifacts, setArtifacts] = useState(null);
  const [chosenClip, setChosenClip] = useState('');
  const [saving, setSaving] = useState(false);
  const [kept, setKept] = useState(null);
  const generation = useClipGeneration();
  // The clip made here last, which Continue carries on from.
  const [lastClip, setLastClip] = useState('');
  const [doneSeen, setDoneSeen] = useState('');
  if (generation.phase === 'done' && generation.id && doneSeen !== generation.id) {
    setDoneSeen(generation.id);
    setLastClip(generation.id);
    setKept(null);
  }

  // Opening reads the project's artifacts: references, and clips to insert.
  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    fetchArtifacts(projectId ? { projectId } : {})
      .then((list) => { if (!cancelled) setArtifacts(Array.isArray(list) ? list : []); })
      .catch(() => { if (!cancelled) setArtifacts([]); });
    return () => { cancelled = true; };
  }, [open, projectId]);

  const sourceRef = source?.artifact ? artifactSource(source.artifact) : null;
  const sourceId = sourceRef?.artifactId || '';
  const roleOf = (a) => referenceRole({ name: artifactSource(a)?.path || a?.path || '' });
  const mediaArtifacts = (artifacts || []).filter((a) => artifactSource(a) && roleOf(a));
  const clips = mediaArtifacts.filter((a) => isVideoArtifact(a) && artifactSource(a).artifactId !== sourceId);
  const tags = referenceTags(references);
  // Frames and ranges are cut by a desktop server only.
  const canCut = !orgMode;
  const selection = canCut ? source?.selection || null : null;
  // The video previewed, as a reference: its selected range, else all of it.
  const sourceVideo = sourceRef ? {
    role: 'video',
    source: selection
      ? { type: 'range', ...sourceRef, start: selection.start, end: selection.end }
      : { type: 'artifact', ...sourceRef },
    name: selection
      ? t('video.generate.rangeName', { range: formatTimeRange(selection) })
      : artifactName(source.artifact),
  } : null;
  const hasVideoReference = references.some((ref) => ref.role === 'video');
  // A cloud server doesn't conform a video: continuing or editing the one
  // previewed needs it at 24 fps at the clip's size already (its sidecar says).
  // Continuing the clip made here last needs nothing.
  const sourceUsable = !orgMode || !sourceRef
    || videoIsConformed(source?.sidecar, { ratio, resolution: defaults.resolution });
  const modes = CLIP_MODES.filter((value) => sourceUsable || value === 'new' || (value === 'continue' && !!lastClip));
  const activeMode = modes.includes(mode) ? mode : 'new';

  const add = (ref) => {
    const next = [...references, { id: refId(), ...ref }];
    const over = referencesOverLimit(next);
    if (over.length) {
      setFormError(t('video.generate.tooMany', { kind: over[0], max: MAX_REFERENCES[over[0]] }));
      return;
    }
    setFormError('');
    setReferences(next);
  };

  const onFiles = async (files) => {
    let pending = referencesBytes(references);
    for (const file of Array.from(files || [])) {
      const role = referenceRole(file);
      if (!role) {
        setFormError(t('video.generate.unsupportedFile', { name: file.name }));
        continue;
      }
      // The server refuses more than this in one request; say so before the upload.
      if (pending + (file.size || 0) > MAX_REFERENCE_TOTAL_BYTES) {
        setFormError(t('video.generate.referencesTooLarge', { name: file.name, mb: MAX_REFERENCE_TOTAL_MB }));
        continue;
      }
      pending += file.size || 0;
      setUploading((n) => n + 1);
      try {
        const saved = await uploadClipReference(file);
        add({ role, source: { type: 'file', fileId: saved.id }, name: file.name, bytes: file.size || 0 });
      } catch (error) {
        setFormError(error?.message || t('video.generate.uploadFailed'));
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  const generate = () => {
    if (!prompt.trim()) {
      setFormError(t('video.generate.needsPrompt'));
      return;
    }
    const usableSource = sourceVideo && sourceUsable ? sourceVideo : null;
    let previousVideo = null;
    let sent = references;
    if (activeMode === 'continue') {
      // Carries on from the clip made here last, else the video previewed (its
      // range if one is selected), else the first video reference.
      const firstVideo = references.find((ref) => ref.role === 'video') || null;
      if (lastClip) previousVideo = lastClip;
      else if (usableSource) previousVideo = usableSource.source;
      else if (firstVideo) {
        previousVideo = firstVideo.source;
        sent = references.filter((ref) => ref !== firstVideo);
      }
    } else if (activeMode === 'edit' && usableSource) {
      sent = [usableSource, ...references];
    }
    if (activeMode !== 'new' && !previousVideo && !(activeMode === 'edit' && (usableSource || hasVideoReference))) {
      setFormError(t('video.generate.needsVideo'));
      return;
    }
    setFormError('');
    void generation.start(clipRequestBody({
      prompt,
      duration,
      ratio,
      resolution: defaults.resolution,
      moderation,
      references: sent,
      previousVideo,
    }));
  };

  // Keeps the finished clip as an artifact of the project: the card the
  // insert and the project's lists know it by.
  const keep = async () => {
    if (kept) return kept;
    setSaving(true);
    setFormError('');
    try {
      const title = prompt.trim().replace(/\s+/g, ' ').slice(0, 60) || t('video.generate.result');
      const saved = await saveClipArtifact(generation.id, { projectId, title, prompt: prompt.trim(), duration, ratio });
      const card = {
        id: saved.artifactId, projectId: saved.projectId || projectId, slug: saved.slug, title, path: saved.path,
        ...(saved.agentPath ? { agentPath: saved.agentPath } : {}),
      };
      setKept(card);
      return card;
    } catch (error) {
      setFormError(clipErrorMessage(error));
      return null;
    } finally {
      setSaving(false);
    }
  };

  const close = () => {
    generation.reset();
    setTab(null);
    setKept(null);
    onClose?.();
  };

  const busy = generation.running || saving;
  const result = generation.phase === 'done' ? generation.id : '';
  const chosen = clips.find((a) => artifactSource(a).artifactId === chosenClip) || null;
  // On the web, clips play from signed links where the deployment has them.
  const draftLinks = useDraftLinks();
  const mintResult = useCallback(() => clipMediaLink(result), [result]);

  return (
    <Modal open={open} onClose={close} size="lg" labelledBy={titleId} backdropWhenNested closeOnBackdrop={!busy}>
      <ModalHeader id={titleId} title={insert ? t('video.insert.title') : t('video.generate.title')} subtitle={insert?.label} onClose={close} />
      <ModalBody>
        <div className="clip-dialog grid gap-3">
          {insert && (
            <BaseToggleGroup
              value={[tab]}
              onValueChange={(next) => { const pick = next.find((v) => v !== tab); if (pick) setTab(pick); }}
              aria-label={t('video.insert.source')}
              className="clip-dialog-segments"
            >
              <BaseToggle value="generate" className="clip-dialog-segment">{t('video.insert.generate')}</BaseToggle>
              <BaseToggle value="existing" className="clip-dialog-segment">{t('video.insert.existing')}</BaseToggle>
            </BaseToggleGroup>
          )}

          {tab === 'generate' && !canGenerate ? (
            <div className="text-sm text-ink-3" role="note">{t('video.generate.unavailable')}</div>
          ) : tab === 'existing' && insert ? (
            <div className="grid gap-2">
              {artifacts === null ? (
                <div className="text-sm text-ink-3"><Spinner /> {t('video.insert.loadingClips')}</div>
              ) : clips.length === 0 ? (
                <div className="text-sm text-ink-3">{t('video.insert.noClips')}</div>
              ) : (
                <fieldset className="clip-dialog-clips">
                  <legend className="sr-only">{t('video.insert.existing')}</legend>
                  {clips.map((a) => {
                    const ref = artifactSource(a);
                    return (
                      <label key={ref.artifactId} className="clip-dialog-clip">
                        <input
                          type="radio"
                          name="clip"
                          value={ref.artifactId}
                          checked={chosenClip === ref.artifactId}
                          onChange={() => setChosenClip(ref.artifactId)}
                        />
                        <span className="truncate">{artifactName(a)}</span>
                      </label>
                    );
                  })}
                </fieldset>
              )}
              {chosen && (
                <ClipPlayer
                  url={videoFileUrl(chosen, { orgMode })}
                  label={artifactName(chosen)}
                  mintLink={orgMode && usesDraftLink(chosen, draftLinks) ? createDraftFileLink : null}
                />
              )}
            </div>
          ) : (
            <>
              <BaseToggleGroup
                value={[activeMode]}
                onValueChange={(next) => { const pick = next.find((v) => v !== activeMode); if (pick) setMode(pick); }}
                aria-label={t('video.generate.mode')}
                className="clip-dialog-segments"
              >
                {modes.map((value) => (
                  <BaseToggle key={value} value={value} className="clip-dialog-segment" disabled={busy}>
                    {t(`video.generate.modes.${value}`)}
                  </BaseToggle>
                ))}
              </BaseToggleGroup>
              <div className="text-sm text-ink-3">{t(`video.generate.modeHints.${activeMode}`)}</div>
              {!sourceUsable && <div className="text-sm text-ink-3">{t('video.generate.needsConformHint')}</div>}

              <label className="grid gap-1" htmlFor={promptId}>
                <span className="text-xs font-bold text-ink">{t('video.generate.prompt')}</span>
                <Textarea
                  id={promptId}
                  rows={4}
                  value={prompt}
                  disabled={busy}
                  aria-describedby={promptHintId}
                  placeholder={t('video.generate.promptPlaceholder')}
                  onChange={setPrompt}
                />
              </label>
              <div id={promptHintId} className="text-sm text-ink-3">{t('video.generate.promptHint')}</div>

              <div className="grid gap-1.5">
                <span className="text-xs font-bold text-ink">{t('video.generate.references')}</span>
                <span className="text-sm text-ink-3">{t('video.generate.referencesLimit', { mb: MAX_REFERENCE_TOTAL_MB })}</span>
                {references.length > 0 && (
                  <ul className="clip-dialog-refs" aria-label={t('video.generate.references')}>
                    {references.map((ref, index) => (
                      <li key={ref.id} className="clip-dialog-ref">
                        <code>{tags[index]}</code>
                        <span className="truncate">{ref.name}</span>
                        <button
                          type="button"
                          className="mini-icon-btn ml-auto"
                          aria-label={t('video.generate.removeReference', { tag: tags[index], name: ref.name })}
                          disabled={busy}
                          onClick={() => setReferences((prev) => prev.filter((r) => r.id !== ref.id))}
                        >
                          {Ico.close(12)}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="flex flex-wrap gap-1.5">
                  <input
                    ref={fileRef}
                    id={fileId}
                    type="file"
                    multiple
                    accept={REFERENCE_ACCEPT}
                    className="sr-only"
                    tabIndex={-1}
                    aria-hidden="true"
                    onChange={(event) => { void onFiles(event.target.files); event.target.value = ''; }}
                  />
                  <Button size="sm" disabled={busy} onClick={() => fileRef.current?.click()} aria-busy={uploading > 0 || undefined}>
                    {uploading > 0 ? <Spinner /> : Ico.upload(14)}
                    {t('video.generate.upload')}
                  </Button>
                  {sourceRef && canCut && (
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => add({
                        role: 'image',
                        source: { type: 'frame', ...sourceRef, at: source.time || 0 },
                        name: t('video.generate.frameName', { time: formatVideoTime(source.time || 0) }),
                      })}
                    >
                      {Ico.image(14)}
                      {t('video.generate.currentFrame', { time: formatVideoTime(source.time || 0) })}
                    </Button>
                  )}
                  {sourceRef && canCut && selection && (
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => add({
                        role: 'video',
                        source: { type: 'range', ...sourceRef, start: selection.start, end: selection.end },
                        name: t('video.generate.rangeName', { range: formatTimeRange(selection) }),
                      })}
                    >
                      {Ico.play(14)}
                      {t('video.generate.selectedRange', { range: formatTimeRange(selection) })}
                    </Button>
                  )}
                  {sourceRef && !canCut && (
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => add({ role: 'video', source: { type: 'artifact', ...sourceRef }, name: artifactName(source.artifact) })}
                    >
                      {Ico.play(14)}
                      {t('video.generate.wholeVideo')}
                    </Button>
                  )}
                  {mediaArtifacts.length > 0 && (
                    <Select
                      size="sm"
                      variant="pill"
                      value=""
                      ariaLabel={t('video.generate.fromArtifacts')}
                      placeholder={t('video.generate.fromArtifacts')}
                      disabled={busy}
                      onValueChange={(id) => {
                        const a = mediaArtifacts.find((item) => artifactSource(item).artifactId === id);
                        if (a) add({ role: roleOf(a), source: { type: 'artifact', ...artifactSource(a) }, name: artifactName(a) });
                      }}
                      options={mediaArtifacts.map((a) => ({ value: artifactSource(a).artifactId, label: artifactName(a) }))}
                    />
                  )}
                </div>
              </div>

              <div className="clip-dialog-params">
                <label className="grid gap-1" htmlFor={durationId}>
                  <span className="text-xs font-bold text-ink">{t('video.generate.duration')}</span>
                  <Input
                    id={durationId}
                    type="number"
                    inputMode="numeric"
                    min={VIDEO_DURATION_MIN}
                    max={VIDEO_DURATION_MAX}
                    value={String(duration)}
                    disabled={busy}
                    onChange={(text) => setDuration(Number(text))}
                    onBlur={() => setDuration(clipOptions({ duration }).duration)}
                  />
                </label>
                <div className="grid gap-1">
                  <span className="text-xs font-bold text-ink">{t('video.generate.ratio')}</span>
                  <Select
                    value={ratio}
                    onValueChange={setRatio}
                    disabled={busy}
                    ariaLabel={t('video.generate.ratio')}
                    options={VIDEO_RATIOS.map((value) => ({ value, label: value }))}
                  />
                </div>
                <div className="grid gap-1">
                  <span className="text-xs font-bold text-ink">{t('video.generate.moderation')}</span>
                  <Select
                    value={moderation}
                    onValueChange={setModeration}
                    disabled={busy}
                    ariaLabel={t('video.generate.moderation')}
                    options={VIDEO_MODERATION.map((value) => ({ value, label: t(`video.generate.moderationLevels.${value}`) }))}
                  />
                </div>
              </div>
              <div className="text-sm text-ink-3">{t('video.generate.costNote')}</div>

              <div id={statusId} role="status" aria-live="polite" className="clip-dialog-status">
                {busy && (
                  <span className="inline-flex items-center gap-2">
                    <Spinner />
                    {generation.unsure
                      ? t('video.generate.mayHaveStarted')
                      : t('video.generate.generating', { elapsed: formatVideoTime(generation.elapsed) })}
                  </span>
                )}
                {generation.phase === 'done' && (kept ? t('video.generate.kept') : t('video.generate.done'))}
              </div>
              {generation.phase === 'failed' && <div role="alert" className="text-sm text-danger">{generation.error}</div>}
              {result && (
                <ClipPlayer
                  url={clipContentUrl(result)}
                  label={t('video.generate.result')}
                  mintLink={draftLinks ? mintResult : null}
                />
              )}
              {result && !projectId && <div className="text-sm text-ink-3">{t('video.generate.keepNeedsProject')}</div>}
            </>
          )}
          {formError && <div role="alert" className="text-sm text-danger">{formError}</div>}
        </div>
      </ModalBody>
      <ModalFooter>
        {busy ? (
          <Button onClick={generation.reset}>{t('video.generate.stopWatching')}</Button>
        ) : (
          <Button variant="subtle" onClick={close}>{t('video.generate.close')}</Button>
        )}
        {tab === 'existing' && insert ? (
          <Button variant="primary" disabled={!chosen} onClick={() => { insert.onInsert(chosen); close(); }}>
            {t('video.insert.insert')}
          </Button>
        ) : result && insert ? (
          <Button
            variant="primary"
            disabled={busy || !projectId}
            onClick={async () => { const card = await keep(); if (card) { insert.onInsert(card); close(); } }}
          >
            {t('video.insert.insert')}
          </Button>
        ) : (
          <>
            {result && projectId && !kept && (
              <Button disabled={busy} onClick={() => { void keep(); }}>{t('video.generate.keep')}</Button>
            )}
            <Button variant="primary" disabled={!canGenerate || busy || uploading > 0} onClick={generate} aria-describedby={statusId}>
              {result ? t('video.generate.again') : t('video.generate.generate')}
            </Button>
          </>
        )}
      </ModalFooter>
    </Modal>
  );
}

export default ClipDialog;
