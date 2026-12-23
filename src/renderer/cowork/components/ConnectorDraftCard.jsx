// Inline connector template card + details modal.
//
// Rendered for a template a cloud turn built (a `response.connector_drafted`
// step, badge 'Connector'). The template is model-written, so every field shows
// as plain text: no Markdown, and the help link is not a link. Nothing is kept
// until the member presses Save, which stores it as their own connector. Once
// saved, Connect opens its connect form, which never sends to the chat.

import { useEffect, useState } from 'react';

import Ico from './Icons';
import Button from './ui/Button';
import { Card } from './ui/Card';
import { Modal, ModalHeader, ModalBody } from './ui/Modal';
import { fetchConnectorDraftSaved, saveConnectorDraft } from '../api';
import { formatList, useTranslation } from '../../lib/i18n';

function text(value) {
  return typeof value === 'string' ? value : '';
}

function FieldRow({ field }) {
  const { t } = useTranslation('chat');
  const notes = [
    field.secret ? t('connectorDraft.field.secret') : null,
    field.required ? t('connectorDraft.field.required') : t('connectorDraft.field.optional'),
  ].filter(Boolean);
  return (
    <li className="mb-2">
      <div className="text-ink">
        {text(field.label)} <span className="text-ink-3">({text(field.name)}, {formatList(notes)})</span>
      </div>
      {text(field.placeholder) && (
        <div className="text-ink-3 text-sm">
          {t('connectorDraft.field.example', { value: text(field.placeholder) })}
        </div>
      )}
      {text(field.help) && <div className="text-ink-3 text-sm">{text(field.help)}</div>}
    </li>
  );
}

function ConnectorDraftModal({ connector, open, onClose }) {
  const { t } = useTranslation('chat');
  const fields = Array.isArray(connector.fields) ? connector.fields : [];
  return (
    <Modal open={open} onClose={onClose} width="min(640px, 92vw)" labelledBy="connector-draft-modal-title">
      <ModalHeader
        id="connector-draft-modal-title"
        title={text(connector.label) || text(connector.connector_id)}
        subtitle={text(connector.description) || undefined}
        onClose={onClose}
      />
      <ModalBody padding="20px 22px">
        {/* Opt back into text selection; the app root sets user-select:none. */}
        <div className="select-text text-base whitespace-pre-wrap [overflow-wrap:anywhere]">
          <div className="s-h3 mb-1.5">{t('connectorDraft.modal.fieldsTitle')}</div>
          <ul className="pl-5" style={{ margin: '0 0 var(--space-4)' }}>
            {fields.map((f) => <FieldRow key={text(f.name)} field={f} />)}
          </ul>
          {text(connector.help_url) && (
            <div className="mb-4">{t('connectorDraft.modal.helpUrl', { url: text(connector.help_url) })}</div>
          )}
          {text(connector.usage_notes) && (
            <>
              <div className="s-h3 mb-1.5">{t('connectorDraft.modal.usageTitle')}</div>
              <div>{text(connector.usage_notes)}</div>
            </>
          )}
        </div>
      </ModalBody>
    </Modal>
  );
}

export default function ConnectorDraftCard({ connector, onConnect }) {
  const { t } = useTranslation('chat');
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [kept, setKept] = useState(false);
  const [status, setStatus] = useState(null); // { kind: 'ok'|'error', text }
  const id = text(connector.connector_id);

  // A connector kept under this id may be an earlier template, which a later
  // turn corrected, so it only changes the wording; Save stays available.
  useEffect(() => {
    let live = true;
    if (!id) return undefined;
    fetchConnectorDraftSaved(id).then((isKept) => {
      if (live && isKept === true) setKept(true);
    });
    return () => { live = false; };
  }, [id]);

  const handleSave = async (e) => {
    e?.stopPropagation?.();
    if (saving || saved) return;
    setSaving(true);
    setStatus(null);
    try {
      await saveConnectorDraft(connector);
      setSaved(true);
      setStatus({ kind: 'ok', text: onConnect ? t('connectorDraft.savedConnect') : t('connectorDraft.saved') });
    } catch (err) {
      setStatus({ kind: 'error', text: err?.message || t('connectorDraft.saveFailed') });
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Card padding="compact" interactive onActivate={() => setOpen(true)} style={{ marginTop: 'var(--space-1)' }}>
        <div className="grid items-center gap-3.5" style={{ gridTemplateColumns: '56px 1fr auto' }}>
          <div
            aria-hidden="true"
            className="flex items-center justify-center text-accent bg-surface-2" style={{ width: 56, height: 56, borderRadius: 'var(--r-lg)', border: '1px solid var(--line)' }}
          >
            {Ico.link(20)}
          </div>

          <div className="min-w-0">
            <div className="s-h3 text-ink overflow-hidden text-ellipsis whitespace-nowrap">
              {text(connector.label) || id}
            </div>
            <div className="text-sm text-ink-3 mt-0.5">
              {status ? (
                <span style={{ color: status.kind === 'error' ? 'var(--danger)' : 'var(--success, #1F8F5F)' }}>
                  {status.text}
                </span>
              ) : kept ? t('connectorDraft.kept') : t('connectorDraft.notSaved')}
            </div>
          </div>

          {saved && onConnect ? (
            <Button
              size="sm"
              variant="primary"
              onClick={(e) => {
                e?.stopPropagation?.();
                onConnect({ id, label: text(connector.label) || id, custom: true });
              }}
            >
              {t('connectorDraft.button.connect')}
            </Button>
          ) : (
            <Button
              size="sm"
              variant={saved ? 'subtle' : 'primary'}
              disabled={saving || saved || !id}
              onClick={handleSave}
            >
              {saved
                ? t('connectorDraft.button.done')
                : saving
                  ? t('connectorDraft.button.saving')
                  : kept
                    ? t('connectorDraft.button.saveAgain')
                    : t('connectorDraft.button.save')}
            </Button>
          )}
        </div>
      </Card>

      <ConnectorDraftModal connector={connector} open={open} onClose={() => setOpen(false)} />
    </>
  );
}
