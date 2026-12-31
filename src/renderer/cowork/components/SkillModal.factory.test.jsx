import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';

const writes = vi.hoisted(() => ({ save: vi.fn(), adapt: vi.fn() }));
vi.mock('../lib/skillsStore', async importOriginal => ({
  ...await importOriginal(), saveSkillAndSync: writes.save, adaptSkillAndSync: writes.adapt,
}));

import { ADAPT_THIN_HEADER } from '../lib/skillAdaptContract';
import { SkillModal } from './SkillModal';

/* The version of debug that Kinds of work writes: its header line and the
   steps of the kind's Plan. */
const debug = {
  label: 'debug', description: 'Find the cause first.', declarative: ADAPT_THIN_HEADER, isBuiltin: false,
  capabilities: { canEdit: true, canDelete: true, canDisable: true }, factoryStepsStartWork: 'design-spec: Design spec (stop), draft',
  adaptation: { form: 'thin', state: 'up_to_date', adaptedFrom: 'v1', current: 'v1' },
};

function open(props) {
  const onClose = vi.fn();
  const onOpenKind = vi.fn();
  render(<SkillModal open onClose={onClose} onSaved={vi.fn()} onError={vi.fn()} factoryReferences supportsStageSteps
    onOpenKind={onOpenKind} initial={debug} {...props} />);
  return { onClose, onOpenKind, form: within(screen.getByRole('dialog')) };
}

beforeEach(() => {
  vi.clearAllMocks();
  writes.save.mockResolvedValue({ label: 'debug' });
  writes.adapt.mockResolvedValue({ label: 'debug' });
});

it("opens the kind's page from a kind's skill, in the form's place", async () => {
  const { form, onClose, onOpenKind } = open();
  await userEvent.click(form.getByRole('button', { name: 'Change these in Kinds of work' }));
  expect(onClose).toHaveBeenCalledOnce();
  expect(onOpenKind).toHaveBeenCalledExactlyOnceWith('debug');
});

it('keeps the link off while the form holds a change, which opening the page would lose', async () => {
  const { form } = open();
  const link = form.getByRole('button', { name: 'Change these in Kinds of work' });
  expect(link).toBeEnabled();
  await userEvent.type(form.getByRole('textbox', { name: 'Description' }), ' Then fix it.');
  expect(link).toBeDisabled();
});

it.each([
  ["a skill that isn't a kind's", { initial: { ...debug, label: 'start-work' } }],
  ['a new skill', { initial: null }],
  ['a sidecar without the kinds’ stages', { onOpenKind: null }],
])('shows no link for %s', (_case, props) => {
  const { form } = open(props);
  expect(form.queryByRole('button', { name: 'Change these in Kinds of work' })).toBeNull();
});

it('saves a version that only changes settings, and still asks for a change where it holds none', async () => {
  const { form } = open();
  const save = form.getByRole('button', { name: /Save/ });
  expect(save).toBeEnabled();
  await userEvent.type(form.getByRole('textbox', { name: 'Description' }), ' Then fix it.');
  await userEvent.click(save);
  await waitFor(() => expect(writes.save).toHaveBeenCalledExactlyOnceWith(
    { label: 'debug', description: 'Find the cause first. Then fix it.', declarative: ADAPT_THIN_HEADER }, true));
});

it.each([
  ['none of its own', { factoryStepsStartWork: undefined }],
  ['one the API answers as null', { factoryStepsStartWork: null }],
])('keeps Save off for a thin version with no change and with %s', (_case, fields) => {
  const { form } = open({ initial: { ...debug, ...fields } });
  expect(form.getByRole('button', { name: /Save/ })).toBeDisabled();
});

it('adapts a skill with a change to its steps alone', async () => {
  const { form } = open({ adapt: 'thin', initial: { ...debug, label: 'start-work', declarative: 'Shipped.', factoryStepsStartWork: undefined, adaptation: null, factorySteps: 'draft' } });
  const save = form.getByRole('button', { name: /Save/ });
  expect(save).toBeDisabled();
  await userEvent.click(form.getByRole('checkbox', { name: 'Use inherited steps' }));
  await userEvent.type(form.getByRole('textbox', { name: /Steps/ }), ', risks: Risks');
  expect(save).toBeEnabled();
  await userEvent.click(save);
  await waitFor(() => expect(writes.adapt).toHaveBeenCalledExactlyOnceWith('start-work',
    { form: 'thin', declarative: `${ADAPT_THIN_HEADER}\n\n`, factorySteps: 'draft, risks: Risks' }));
});
