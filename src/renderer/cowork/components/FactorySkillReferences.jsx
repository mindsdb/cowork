import { Fragment, useId } from 'react';
import { PLUGIN_SKILL_NAME_PATTERN, WORK_KINDS } from '../../../shared/factory-contract';
import { useTranslation } from '../../lib/i18n';
import { flowFor } from '../factory/flow';
import { builtinSkillName } from '../lib/skillAdaptContract';
import { Field, Input } from './ui';

// Only write a field the user edited. In a layered skill, an absent key
// inherits the next layer's declaration and an explicitly empty key clears it.
export function skillReferenceFields(initial, label, edits) {
  const kind = WORK_KINDS.find(value => value.replaceAll('_', '-') === builtinSkillName(label.trim()));
  const pairs = new Map();
  for (const pair of (initial?.factoryAgents || '').split(',')) {
    const separator = pair.indexOf(':');
    if (separator > 0) pairs.set(pair.slice(0, separator).trim(), pair.slice(separator + 1).trim());
  }
  const changes = {};
  let agentsChanged = false;
  const rows = (kind ? flowFor(kind) : []).map(agent => {
    const key = agent.replaceAll('_', '-');
    const stored = pairs.get(key) ?? '';
    const value = edits[agent] ?? stored;
    const slug = value.trim();
    if (edits[agent] !== undefined && slug !== stored) {
      agentsChanged = true;
      if (slug) pairs.set(key, slug);
      else pairs.delete(key);
    }
    return { agent, value, invalid: edits[agent] !== undefined && !!slug && !PLUGIN_SKILL_NAME_PATTERN.test(slug) };
  });
  if (agentsChanged) changes.factoryAgents = [...pairs].map(([role, slug]) => role + ': ' + slug).join(', ');
  const requires = edits.factoryRequires ?? initial?.factoryRequires ?? '';
  const slugs = requires.trim() ? requires.split(',').map(slug => slug.trim()) : [];
  if (edits.factoryRequires !== undefined && requires !== (initial?.factoryRequires ?? null)) {
    changes.factoryRequires = slugs.join(', ');
  }
  const requiresInvalid = edits.factoryRequires !== undefined && slugs.some(slug => !PLUGIN_SKILL_NAME_PATTERN.test(slug));
  return { rows, requires, requiresInvalid, changes };
}

export function FactorySkillReferences({ fields, onChange, serverErrors, inputStyle }) {
  const { t } = useTranslation('library');
  const { t: writers } = useTranslation('factoryLibrary');
  const id = useId();
  const style = { ...inputStyle, fontFamily: 'var(--font-mono)', fontSize: 12.5 };
  return <section aria-labelledby={id} className="mt-1.5 flex flex-col gap-3 border-0 border-t border-solid border-line pt-3.5">
    <h3 id={id} className="m-0 text-[12px] leading-[18px] font-semibold tracking-[.02em] text-ink-3">{t('skillModal.factory.title')}</h3>
    {fields.rows.length > 0 && <div role="group" aria-labelledby={id + '-agents'}>
      <p id={id + '-agents'} className="m-0 mb-1.5 text-[14px] font-medium text-ink-2">{t('skillModal.factory.agents')}</p>
      <div className="grid grid-cols-[76px_minmax(0,1fr)] items-center gap-x-2.5 gap-y-1.5">
        {fields.rows.map(({ agent, value, invalid }) => <Fragment key={agent}>
          <label htmlFor={id + agent} className="text-[13px] text-ink-2">{writers('writers.' + agent)}</label>
          <Input id={id + agent} value={value} onChange={next => onChange(agent, next)}
            aria-invalid={invalid || serverErrors.factoryAgents || undefined}
            aria-describedby={id + (invalid ? agent + '-error' : serverErrors.factoryAgents ? '-agents-error' : '-agents-help')}
            style={{ ...style, height: 30 }} />
          {invalid && <p id={id + agent + '-error'} role="alert" className="col-span-2 m-0 text-xs text-danger-text">{t('skillModal.factory.invalidName')}</p>}
        </Fragment>)}
      </div>
      {serverErrors.factoryAgents && <p id={id + '-agents-error'} role="alert" className="mt-1.5 text-xs text-danger-text">{t('skillModal.factory.invalidAgents')}</p>}
      <p id={id + '-agents-help'} className="m-0 mt-1.5 text-[12px] leading-[1.45] text-ink-4">{t('skillModal.factory.agentsHelp')}</p>
    </div>}
    <Field label={t('skillModal.factory.requires')} help={t('skillModal.factory.requiresHelp')}
      className="[&>label]:text-[14px] [&>label]:leading-[21px] [&>p]:text-[12px] [&>p]:leading-[1.45]"
      error={fields.requiresInvalid || serverErrors.factoryRequires ? t('skillModal.factory.invalidRequires') : undefined}>
      <Input value={fields.requires} placeholder={t('skillModal.factory.none')} onChange={next => onChange('factoryRequires', next)}
        style={{ ...style, height: 34 }} />
    </Field>
  </section>;
}
