/*
 * A permission card's whole request and the lasting choices the agent's own
 * prompt offers. cowork-server's cowork/factory/claude_permission_choices.py
 * builds a Claude Code agent's choices, and cowork/factory/engine_asks.py a
 * Codex · MindsHub agent's. The window words each choice from its decision
 * and the words it keeps, and sends back only the decision.
 */
import { useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import type { FactoryAsk, PermissionChoice, PermissionGrant } from './types';

/* What a Claude Code choice keeps lasts until the agent's session ends, for
   its helper agents too. An engine's lasts for its task. */
function scopeLine(ask: FactoryAsk): string | null {
  if (ask.harness === 'codex_engine') return 'asks.permission.scope.task';
  if (ask.harness === 'claude_code') return 'asks.permission.scope.session';
  return null;
}

/** The request as the agent sent it: the whole command, each file, site and
 * argument by name, and a patch's text. A request the card withholds names
 * its program and why. `named` leaves out what the card's question already
 * names (askHeadings' grant). */
export function PermissionRequest({ grant, named }: { grant: PermissionGrant; named: boolean }) {
  const { t } = useTranslation('factory');
  if (grant.withheld) {
    return <p role="note" className="factory-ask__withheld">
      {t('asks.permission.withheld.' + grant.withheld + (grant.program ? 'Program' : ''), { program: grant.program })}
    </p>;
  }
  const values = named ? [] : [grant.tool_name, grant.command, ...grant.paths, ...grant.hosts].filter(Boolean);
  if (!values.length && !grant.arguments.length && !grant.patch) return null;
  return <div className="code-decision-tray__detail">
    {values.map((value, index) => <pre key={index}>{value}</pre>)}
    {grant.arguments.length > 0 && <dl className="factory-ask__arguments">
      {grant.arguments.map(argument => <div key={argument.name}>
        <dt>{argument.name}</dt><dd><pre>{argument.value}</pre></dd>
      </div>)}
    </dl>}
    {grant.patch && <pre className="factory-ask__patch" aria-label={t('asks.permission.patch')}>{grant.patch}</pre>}
  </div>;
}

/* A choice's words: what it allows from then on, each rule, folder or site
   as code. */
function ChoiceText({ choice }: { choice: PermissionChoice }) {
  const { t } = useTranslation('factory');
  const [before, after = ''] = t('asks.permission.choices.' + choice.decision, { values: '' }).split('');
  return <>{before}{choice.keeps.map((kept, index) => <span key={kept}>
    {index > 0 && (index === choice.keeps.length - 1 ? t('asks.permission.and') : ', ')}<code>{kept}</code>
  </span>)}{after}</>;
}

/** The lasting choices, each one click, or two for a choice that allows more
 * than its words suggest. A Codex tab offers none on the card: its own
 * Terminal keeps them, and Codex goes on after a Deny. */
export function PermissionChoices({ ask, grant, disabled, onChoose }: {
  ask: FactoryAsk; grant: PermissionGrant; disabled: boolean; onChoose: (choice: PermissionChoice) => void;
}) {
  const { t } = useTranslation('factory');
  /* The warned choice whose first click asked for a second. */
  const [armed, setArmed] = useState<string | null>(null);
  if (ask.harness === 'codex_tab') return <p className="text-sm text-ink-2">{t('asks.permission.codexTab')}</p>;
  if (!grant.choices.length) return null;
  const scope = scopeLine(ask);
  return <fieldset className="factory-ask__question factory-ask__permission-choices" disabled={disabled}>
    <legend>{t('asks.permission.lasting')}</legend>
    {scope && <p className="factory-ask__permission-scope text-sm">{t(scope)}</p>}
    <div className="factory-ask__choices">{grant.choices.map(choice => {
      const confirming = armed === choice.decision;
      const warningId = `${ask.ask_id}-${choice.decision}-warning`;
      return <div key={choice.decision} className="factory-ask__permission-choice">
        <Button size="sm" variant={confirming ? 'danger' : 'default'} disabled={disabled}
          aria-describedby={choice.warning ? warningId : undefined}
          onClick={() => {
            if (choice.warning && !confirming) setArmed(choice.decision);
            else onChoose(choice);
          }}>
          {/* One span, so the Button's row lays the words and their code out as one line of text. */}
          <span><ChoiceText choice={choice} />{confirming && <>{' · '}{t('asks.permission.confirm')}</>}</span>
        </Button>
        {choice.warning && <p id={warningId} className="factory-ask__permission-warning text-sm">
          {t('asks.permission.warnings.' + choice.warning)}</p>}
      </div>;
    })}</div>
  </fieldset>;
}
