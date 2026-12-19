// In-app confirmation modal — a thin wrapper over the shared <Modal>
// primitive (Base UI). Portal, focus trap + restore, body-scroll lock,
// Esc + backdrop dismissal, and ARIA all come from Modal; Enter-to-confirm
// is confirm-specific so it stays here. Replaces the native window.confirm
// alert so destructive flows match the rest of the UX.
//
// Usage pattern: lift state for `open` + `payload` to the parent, then
// call onConfirm(payload) from inside this modal.

import { useCallback, useEffect, useState } from 'react';
import { Modal, ModalHeader, ModalBody, ModalFooter } from './ui/Modal';
import { Alert, Button } from './ui';
import { useTranslation } from '../../lib/i18n';

export function ConfirmModal({
  open,
  title: titleProp,
  message,
  confirmLabel: confirmLabelProp,
  cancelLabel: cancelLabelProp,
  destructive = false,
  // While truthy the action is in flight: both buttons disable, the confirm
  // button shows a spinner + `busyLabel`, and Enter is suppressed. Stops
  // repeat-fires of an in-flight async action (e.g. a second sign-out
  // request).
  busy = false,
  confirmDisabled = false,
  // Whether `busy` also locks the modal shut. Default false keeps Esc and
  // backdrop dismissal suppressed while busy, which is what every caller
  // wants for work that finishes in a moment. A caller whose work can outlast
  // the person's patience passes true: the spinner stays, the confirm button
  // stays disabled, but Esc, the backdrop and Cancel all work again, so a slow
  // reply cannot leave the dialog as the app's only exit.
  dismissableWhileBusy = false,
  // A line under the message for what is still happening. Sign-out uses it
  // once the dialog is dismissable and the work has not replied yet.
  note,
  busyLabel,
  error,
  // Where focus goes when the dialog closes (Modal's finalFocus); the
  // element that opened it by default.
  finalFocus,
  onConfirm,
  onClose,
}) {
  const { t } = useTranslation('shell');
  const title = titleProp === undefined ? t('confirm.title') : titleProp;
  const confirmLabel = confirmLabelProp === undefined ? t('confirm.confirm') : confirmLabelProp;
  const cancelLabel = cancelLabelProp === undefined ? t('common.cancel') : cancelLabelProp;
  const canConfirm = !busy && !confirmDisabled;
  const locked = busy && !dismissableWhileBusy;
  // Enter-to-confirm. Esc, backdrop and X dismissal are Modal's job
  // (disabled while locked via `dismissible` below).
  // Armed a task late so the Enter that opened the dialog can't confirm it.
  // Repeats are swallowed so a held Enter can't click the focused button.
  useEffect(() => {
    if (!open || !canConfirm) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Enter') return;
      if (e.repeat) { e.preventDefault(); return; }
      if (e.target?.closest?.('button')) return;
      onConfirm?.();
    };
    const arm = window.setTimeout(() => window.addEventListener('keydown', onKey));
    return () => {
      window.clearTimeout(arm);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, canConfirm, onConfirm]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      // Confirm dialogs are deliberately narrow — keep the prior 420px.
      width="min(420px, 92vw)"
      labelledBy="confirm-modal-title"
      dismissible={!locked}
      finalFocus={finalFocus}
    >
      <ModalHeader id="confirm-modal-title" title={title} onClose={onClose} />
      {/* ModalBody sets no text typography — carry the muted body style
          (matches ModalHeader's s-h3) so the message stays 14px/--ink-2
          rather than inheriting the larger, darker root default. */}
      {(message || note || error) && (
        <ModalBody>
          <div className="grid gap-3">
            {message && <div className="s-body">{message}</div>}
            {note && <div className="s-body" style={{ color: 'var(--ink-3)' }}>{note}</div>}
            {error && <Alert variant="danger">{error}</Alert>}
          </div>
        </ModalBody>
      )}
      <ModalFooter
        cancel={(
          <Button variant="subtle" onClick={onClose} disabled={locked}>
            {cancelLabel}
          </Button>
        )}
      >
        <Button
          // The deliberate "yes, do it" moment: destructive confirms use the
          // escalated solid-red variant; everything else, the accent CTA.
          variant={destructive ? 'danger-solid' : 'primary'}
          onClick={() => { if (canConfirm) onConfirm?.(); }}
          disabled={!canConfirm}
          autoFocus
        >
          {busy && (
            <span
              aria-hidden="true"
              className="w-[13px] h-[13px] rounded-full border-2 border-solid border-[rgba(255,255,255,0.4)] border-t-white inline-block [animation:spin_0.7s_linear_infinite]"
            />
          )}
          {busy ? (busyLabel || confirmLabel) : confirmLabel}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

// Awaitable stand-in for window.confirm: `const [confirm, confirmModal] =
// useConfirm()`, render `confirmModal`, then `if (!(await confirm({ title,
// message, confirmLabel, destructive }))) return;`.
export function useConfirm() {
  const [request, setRequest] = useState(null);
  const confirm = useCallback((options) => new Promise((resolve) => {
    setRequest({ options, resolve });
  }), []);
  const settle = (answer) => {
    request?.resolve(answer);
    setRequest(null);
  };
  const element = (
    <ConfirmModal
      {...request?.options}
      open={!!request}
      onClose={() => settle(false)}
      onConfirm={() => settle(true)}
    />
  );
  return [confirm, element];
}
