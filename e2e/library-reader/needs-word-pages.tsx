/* `?scenario=needs-word`: a findings page with a "Needs your word" section of
   two open items and the skill's closing line, between other sections.
   `?scenario=question-card` draws an open and an answered page question as
   the Inbox shows them. Both follow the E-Reader and H-Question boards'
   samples, so a capture sits beside its board. */
import React from 'react';
import { FactoryAskCards } from '../../src/renderer/cowork/factory/asks/FactoryAskCards';
import type { FactoryAsk } from '../../src/renderer/cowork/factory/asks/types';

export function needsWordFixture(params: URLSearchParams): { title: string; body: string } | null {
  if (params.get('scenario') !== 'needs-word') return null;
  const title = 'Login flake: the cookie parser throws on an empty Set-Cookie header';
  return {
    title,
    body: [
      '# ' + title,
      '## What I found',
      '17 of 20 runs passed. In the three that failed, every failure follows a login response with an empty `Set-Cookie` header. The test isn\'t flaky: the cookie parser throws.',
      '## Where it stands',
      'Part b is done. The header still arrives empty when the session store is down, so part a stays open.',
      '## What I recommend',
      'Keep both parts, and run the login test 50 times before review.',
      '## Needs your word',
      '- [q1] Should part a wait for the session store fix?\n- [q2] Is 100 runs on CI too slow for every PR?',
      'Each of these waits on you in the Inbox, and your answer is written back here.',
      '## How I checked',
      'I ran `pnpm test login --repeat 20` on the branch and logged each response\'s headers.',
    ].join('\n\n'),
  };
}

const QUESTION: FactoryAsk = {
  ask_id: 'pq_open', kind: 'question', project_id: 'project-alpha', session_id: 'build-12', agent_name: 'build-12',
  work_item_id: '12', summary: 'Should the third try wait longer than the second?', opened_at: '2026-12-07T12:00:00Z',
  state: 'open', grant: null, questions: [{ text: 'Should the third try wait longer than the second?', options: [], multi_select: false }],
  secret: false, answerable_in: ['inbox'], expires_at: null, decision: null, sent_at: null, refused_at: null,
  repeatedly_asking: false, repeatedly_asking_until: null, queue_blocked: false,
  page_id: 'page-sync', line: 14, item_key: 'q1', page_title: 'Sync retries: two things to fix before review',
};
const ANSWERED: FactoryAsk = {
  ...QUESTION, ask_id: 'pq_answered', state: 'answered', item_key: 'q2', line: 16,
  summary: 'Should each try log its wait?', questions: [{ text: 'Should each try log its wait?', options: [], multi_select: false }],
  answer_text: 'yes, one line per try',
};

export function QuestionCards({ layout }: { layout: 'cards' | 'rows' }) {
  return <div style={{ width: 1012, padding: 16 }} data-testid="question-cards">
    <FactoryAskCards layout={layout} asks={[QUESTION, ANSWERED]} workItemTitle={() => 'Add retry to the sync job'}
      onAnswer={async () => {}} onOpenTerminal={() => {}} onOpenPage={() => {}}
      agentRow={() => ({ name: 'build-12', flow_agent: 'build' })} />
  </div>;
}
